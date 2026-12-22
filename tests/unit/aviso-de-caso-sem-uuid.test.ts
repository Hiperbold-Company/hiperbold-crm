/**
 * O aviso de caso não pede para ninguém digitar um id de 36 caracteres: o caso
 * é nomeado por um código curto, e o comando com esse código o resolve pelas
 * entregas feitas àquele número.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

import { codigoCurtoDoCaso } from "@/lib/escalacao/codigo-curto-do-caso";
import { limparCacheDoNumeroInterno } from "@/lib/escalacao/numero-interno-de-aviso";
import { consumirComResultado } from "@/lib/escalacao/resposta-whatsapp-ao-caso";
import { montarAvisoDeCaso } from "@/lib/escalacao/texto-do-aviso";

const ORG = "11111111-1111-4111-8111-111111111111";
const SESSION = "22222222-2222-4222-8222-222222222222";
const PHONE = "+5531992220002";
const CASE = "0b1f7a2e-0000-4000-8000-000000000001";
const OUTRO_COM_MESMO_CODIGO = "0b1f9999-0000-4000-8000-000000000002";

const mocks = vi.hoisted(() => ({ send: vi.fn(async () => ({ externalId: "ack" })) }));

vi.mock("@/lib/audit", () => ({ audit: vi.fn(async () => undefined) }));
vi.mock("@/lib/escalacao/aviso-ao-suporte.handler", () => ({
  criarTransporteDoAviso: async () => ({
    configurado: async () => true,
    resolveDestino: async () => ({ to: PHONE }),
    envia: mocks.send,
  }),
}));
vi.mock("@/lib/agent-engine/pacing/ledger-supabase", () => ({
  criarPacingDoCanal: async () => ({
    decide: async () => ({ liberado: true }),
    registraEnvio: async () => undefined,
  }),
}));

type Linha = Record<string, unknown>;

function entrega(over: Linha = {}): Linha {
  return {
    organization_id: ORG,
    channel_session_id: SESSION,
    destino: PHONE,
    status: "enviado",
    case_id: CASE,
    created_at: "2026-12-21T10:00:00.000Z",
    ...over,
  };
}

/** Aplica `eq` e `in` de verdade: sem isso o isolamento não seria medido. */
function db(entregas: Linha[], opcoes: { membro?: boolean; modo?: "fixo" | "responsavel" } = {}) {
  const rpc = vi.fn(async (..._args: unknown[]) => ({ data: "accepted", error: null }));
  const from = (tabela: string) => {
    let linhas: Linha[] = tabela === "entregas_de_aviso_de_caso" ? [...entregas] : [];
    const b: Record<string, unknown> = {};
    b.select = () => b;
    b.order = () => b;
    b.is = () => b;
    b.not = () => b;
    b.limit = () => b;
    b.eq = (c: string, v: unknown) => ((linhas = linhas.filter((l) => l[c] === v)), b);
    b.in = (c: string, v: unknown[]) => ((linhas = linhas.filter((l) => v.includes(l[c]))), b);
    b.maybeSingle = async () => ({
      data:
        tabela === "config_aviso_de_caso"
          ? {
              telefone_destino: PHONE,
              destino_jid: null,
              resposta_whatsapp_habilitada: true,
              channel_session_id: SESSION,
              destino_modo: opcoes.modo ?? "fixo",
            }
          : null,
      error: null,
    });
    b.then = (resolve: (x: unknown) => unknown) =>
      resolve({
        data: tabela === "user_organizations" && opcoes.membro ? [{ whatsapp_e164: PHONE }] : linhas,
        error: null,
      });
    return b;
  };
  return { rpc, client: { rpc, from } as never };
}

const entrada = (texto: string) => ({
  organizationId: ORG,
  channelSessionId: SESSION,
  identidade: { kind: "phone" as const, phone: PHONE, lid: null },
  direction: "inbound" as const,
  texto,
  externalId: "msg-1",
});

const respostas = (rpc: ReturnType<typeof db>["rpc"]) =>
  rpc.mock.calls.filter((c) => c[0] === "fn_responder_caso_por_whatsapp").map((c) => c[1]);

beforeEach(() => {
  vi.clearAllMocks();
  limparCacheDoNumeroInterno();
});

describe("o texto do aviso", () => {
  it("fora do link, não leva o id do caso e ensina o comando com o código", () => {
    const link = `https://crm.exemplo.com.br/app/ai/cases?caso=${CASE}`;
    const texto = montarAvisoDeCaso({
      marca: "Acme CRM",
      idioma: "pt-BR",
      kind: "financeiro",
      source: "agent",
      title: "Desconto",
      summary: null,
      blocker: null,
      caseId: CASE,
      nomeDoCliente: "Maria",
      link,
      respostaWhatsappHabilitada: true,
    });
    expect(codigoCurtoDoCaso(CASE)).toBe("#0B1F");
    expect(texto.replace(link, "")).not.toContain(CASE);
    expect(texto).toContain("Caso: #0B1F");
    expect(texto).toContain("RESPONDER #0B1F <resposta ou decisão>");
    expect(texto).toContain("PERGUNTAR #0B1F <pergunta ao cliente>");
  });
});

describe("o comando com o código", () => {
  it("resolve o caso pela entrega feita a este número", async () => {
    const banco = db([entrega()]);
    const r = await consumirComResultado(banco.client, entrada("responder 0b1f Pode dar 10%."));
    expect(r).toEqual({ consumed: true, result: "accepted" });
    expect(respostas(banco.rpc)).toEqual([
      expect.objectContaining({ p_case: CASE, p_action: "resolved", p_body: "Pode dar 10%." }),
    ]);
  });

  it.each([
    ["de outra organização", [entrega({ organization_id: "outra" })]],
    ["de outro número", [entrega({ destino: "+5511900000000" })]],
    ["que não chegou a sair", [entrega({ status: "falhou" })]],
    ["com o mesmo código em dois casos", [entrega(), entrega({ case_id: OUTRO_COM_MESMO_CODIGO })]],
  ])("não resolve caso %s: responde o formato", async (_nome, entregas) => {
    const banco = db(entregas);
    const r = await consumirComResultado(banco.client, entrada("RESPONDER #0B1F Pode."));
    expect(r).toEqual({ consumed: true, result: "malformed" });
    expect(respostas(banco.rpc)).toEqual([]);
    expect(mocks.send).toHaveBeenCalledWith(
      ORG,
      expect.anything(),
      { to: PHONE },
      expect.stringContaining("RESPONDER #0B1F"),
    );
  });

  it("frase de cliente da equipe que começa com o verbo segue como conversa", async () => {
    const banco = db([entrega()], { membro: true, modo: "responsavel" });
    const r = await consumirComResultado(banco.client, entrada("Responder com calma, por favor."));
    expect(r).toEqual({ consumed: false, result: null });
    expect(mocks.send).not.toHaveBeenCalled();
  });

  it("fora da conexão dos avisos, \"Responder\" de um membro segue como mensagem dele", async () => {
    const banco = db([entrega()], { membro: true, modo: "responsavel" });
    const r = await consumirComResultado(banco.client, {
      ...entrada("Responder"),
      channelSessionId: "33333333-3333-4333-8333-333333333333",
    });
    expect(r).toEqual({ consumed: false, result: null });
  });
});
