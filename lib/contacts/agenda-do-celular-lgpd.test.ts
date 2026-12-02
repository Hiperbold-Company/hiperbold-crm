/**
 * A agenda do celular e o titular apagado a pedido (LGPD) — #3432, a SEGUNDA
 * porta do defeito.
 *
 * A primeira porta (a agenda do app pelo canal oficial, `ingestMetaAppContactSync`) foi
 * fechada perguntando `fn_titular_apagado_a_pedido` ANTES de qualquer escrita,
 * com falha fechada (`lib/channels/meta/ingest.ts`). A sincronização da agenda
 * do celular ("Sincronizar agenda do celular", #2736) chama a MESMA
 * `fn_upsert_wa_contact` sem fazer essa pergunta: a anonimização zera o telefone
 * (`phone_number = null`) e apaga `contact_phones`, então a pré-leitura não
 * acha a ficha e o upsert CRIA uma nova — com o número e o nome da agenda.
 *
 * O que este arquivo mede: a porta da agenda faz a MESMA pergunta, em LOTE (o
 * helper `perguntarTitularesApagadosNoLote`, migration 1054, porte da 9321 do oficial), e o desfecho é o
 * mesmo da porta fechada — não cria nada; na dúvida (erro ou resposta fora do
 * contrato) também não cria.
 */
import { describe, expect, it } from "vitest";

import type { ContatoDoAparelho } from "@/lib/channels";
import { canonicalPhoneBR } from "@/lib/channels/phone-variants";

import { ChecagemLgpdIndisponivelError, sincronizarAgendaDoCelular, type AgendaDeps } from "./agenda-do-celular";

const ORG = "22222222-2222-4222-8222-222222222222";
const USER = "11111111-1111-4111-8111-111111111111";
/** O número como a agenda do aparelho costuma entregar: sem o nono dígito. */
const TELEFONE_DA_AGENDA = "+553188887777";
/** O mesmo número na forma canônica do CRM — é a que a pergunta do lote devolve. */
const TELEFONE_CANONICO = canonicalPhoneBR(TELEFONE_DA_AGENDA);

function contatoDaAgenda(): ContatoDoAparelho {
  return {
    id: `${TELEFONE_DA_AGENDA.slice(1)}@c.us`,
    name: "Ana Souza",
    pushname: null,
    isMyContact: true,
    isWAContact: true,
    isMe: false,
  };
}

function depsDaAgenda(opcoes: { apagados?: string[]; erroDaPergunta?: string } = {}) {
  const upserts: Array<{ telefone: string }> = [];
  const audits: Array<{ metadata?: Record<string, unknown> }> = [];
  const deps = {
    // A agenda entrega UMA pessoa — a que pediu anonimização.
    listarPagina: async () => [contatoDaAgenda()],
    // A ficha anonimizada não tem mais telefone: a pré-leitura não acha nada.
    telefonesExistentes: async () => new Set<string>(),
    upsertContato: async ({ telefone }: { telefone: string }) => {
      upserts.push({ telefone });
      return `contato-${upserts.length}`;
    },
    // A pergunta LGPD em lote — a MESMA das duas portas.
    titularesApagados: async () =>
      opcoes.erroDaPergunta
        ? { apagados: new Set<string>(), erro: opcoes.erroDaPergunta }
        : { apagados: new Set((opcoes.apagados ?? []).map(canonicalPhoneBR)) },
    emitirContatoCriado: async () => undefined,
    marcarOrigem: async () => undefined,
    gravarNomeDaAgenda: async () => undefined,
    audit: async (entry: unknown) => {
      audits.push(entry as { metadata?: Record<string, unknown> });
    },
  } as AgendaDeps;
  return { deps, upserts, audits };
}

async function sincronizar(deps: AgendaDeps) {
  return sincronizarAgendaDoCelular(deps, {
    organizationId: ORG,
    session: "s1",
    actorUserId: USER,
    requestId: "req-lgpd",
  });
}

describe("agenda do celular e o titular apagado a pedido", () => {
  it("titular apagado: não cria ficha e conta como ignorado", async () => {
    const { deps, upserts, audits } = depsDaAgenda({ apagados: [TELEFONE_CANONICO] });

    const resumo = await sincronizar(deps);

    expect(upserts).toEqual([]);
    expect(resumo.importados).toBe(0);
    expect(resumo.ignorados).toBe(1);
    expect(resumo.erros).toBe(0);
    // O resumo auditado é o que a tela mostra: nada foi criado.
    expect(audits.at(-1)?.metadata).toMatchObject({ importados: 0, ignorados: 1 });
  });

  it("a marca casa com as duas grafias do número", async () => {
    // O lote devolve sempre a forma canônica; a agenda pode entregar a outra.
    const { deps, upserts } = depsDaAgenda({ apagados: [TELEFONE_CANONICO] });

    await sincronizar(deps);

    expect(upserts).toEqual([]);
  });

  it("a pergunta falha: falha fechada — nada é criado", async () => {
    const { deps, upserts } = depsDaAgenda({ erroDaPergunta: "rpc indisponível" });

    await expect(sincronizar(deps)).rejects.toThrow(/titular_apagado/);
    // Classe própria: a rota responde 503 lgpd_check_unavailable, não "o WhatsApp não respondeu" (I1).
    await expect(sincronizar(deps)).rejects.toBeInstanceOf(ChecagemLgpdIndisponivelError);
    expect(upserts).toEqual([]);
  });

  it("controle: titular não apagado segue o fluxo e cria a ficha", async () => {
    const { deps, upserts } = depsDaAgenda({ apagados: [] });

    const resumo = await sincronizar(deps);

    expect(upserts).toEqual([{ telefone: TELEFONE_DA_AGENDA }]);
    expect(resumo.importados).toBe(1);
    expect(resumo.ignorados).toBe(0);
  });
});

describe("o helper do lote (perguntarTitularesApagadosNoLote)", () => {
  it("pergunta UMA vez pelo lote inteiro, com os números canônicos e sem repetição", async () => {
    const { perguntarTitularesApagadosNoLote } = await import("@/lib/channels/meta/titular-apagado");
    const chamadas: Array<{ nome: string; args: Record<string, unknown> }> = [];
    const admin = {
      rpc: async (nome: string, args: Record<string, unknown>) => {
        chamadas.push({ nome, args });
        return { data: [TELEFONE_CANONICO], error: null };
      },
    };

    const r = await perguntarTitularesApagadosNoLote(admin as never, ORG, [
      TELEFONE_DA_AGENDA,
      TELEFONE_CANONICO,
      "",
    ]);

    expect(chamadas).toHaveLength(1);
    expect(chamadas[0]!.nome).toBe("fn_titulares_apagados_a_pedido");
    expect(chamadas[0]!.args).toEqual({ p_org: ORG, p_telefones: [TELEFONE_CANONICO] });
    expect(r.apagados.has(TELEFONE_CANONICO)).toBe(true);
    expect(r.erro).toBeUndefined();
  });

  it("lote vazio não consulta o banco", async () => {
    const { perguntarTitularesApagadosNoLote } = await import("@/lib/channels/meta/titular-apagado");
    let consultas = 0;
    const admin = { rpc: async () => ((consultas += 1), { data: [], error: null }) };
    const r = await perguntarTitularesApagadosNoLote(admin as never, ORG, []);
    expect(consultas).toBe(0);
    expect(r.apagados.size).toBe(0);
  });

  it("resposta que não é lista é pergunta sem resposta (erro), nunca 'ninguém apagado'", async () => {
    const { perguntarTitularesApagadosNoLote } = await import("@/lib/channels/meta/titular-apagado");
    const admin = { rpc: async () => ({ data: null, error: null }) };
    const r = await perguntarTitularesApagadosNoLote(admin as never, ORG, [TELEFONE_DA_AGENDA]);
    expect(r.erro).toBeTruthy();
  });
});
