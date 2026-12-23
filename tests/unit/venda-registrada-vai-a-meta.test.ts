/**
 * A venda registrada vai à Meta como compra (1311). A Meta aqui é um servidor HTTP de verdade, que guarda o
 * que recebeu: o que se afirma é o corpo que chegou. A CONTA do valor e a reserva são do banco e têm prova
 * própria em `tests/invariants/venda-registrada-vai-a-meta.test.ts`; aqui a resposta dele entra pronta.
 */
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { conversaoDeVendaHandler } from "@/lib/conversoes/envio.handler";
import { conversaoDeEtapaMetaHandler } from "@/lib/conversoes/etapa-meta.handler";
import { conversaoDeNascimentoMetaHandler } from "@/lib/conversoes/nascimento-meta.handler";
import { conversaoDeQualificacaoHandler } from "@/lib/conversoes/qualificacao.handler";
import type { EventRow } from "@/lib/event-log/dispatcher";
import { createAdminClient } from "@/lib/supabase/admin";

vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: vi.fn() }));

const ORG = "11111111-1111-1111-1111-111111111111";
const LEAD = "22222222-2222-2222-2222-222222222222";
const VENDA = "55555555-5555-4555-8555-555555555555";
const CHAVE = `Venda:${VENDA}`;
const DIA = 24 * 60 * 60 * 1000;

type Linha = Record<string, unknown>;
interface EventoRecebido {
  event_name: string;
  event_time: number;
  event_id: string;
  custom_data: { value: number; currency: string };
}

let servidor: Server;
let recebidos: EventoRecebido[] = [];
let resposta: { status: number; corpo: string };

let lead: Linha;
let contato: Linha;
let conexao: Linha | null;
/** O livro-razão, uma linha por evento, como o índice único do banco. */
let livro: Record<string, Linha>;
/** O que o banco responde à reserva, e a ordem do que o envio pediu a ele. */
let reserva: Linha;
let pedidos: Linha[];
let conclusoes: Linha[];

function banco() {
  return {
    from(tabela: string) {
      const filtros: Linha = {};
      const q = {
        select: () => q,
        eq: (coluna: string, valor: unknown) => {
          filtros[coluna] = valor;
          return q;
        },
        maybeSingle: async () => {
          const linhas: Record<string, unknown> = {
            crm_leads: filtros.id === LEAD ? lead : null,
            contacts: contato,
            ad_platform_connections: conexao,
            ad_conversion_dispatches: livro[String(filtros.event_name)] ?? null,
          };
          return { data: linhas[tabela] ?? null, error: null };
        },
        upsert: async (valores: Linha) => {
          const nome = String(valores.event_name);
          livro[nome] = { ...livro[nome], ...valores };
          return { error: null };
        },
      };
      return q;
    },
    rpc: async (nome: string, args: Linha = {}) => {
      if (nome === "fn_reservar_compra_meta") {
        pedidos.push({ ...args, jaRecebidos: recebidos.length });
        return { data: reserva, error: null };
      }
      if (nome === "fn_concluir_compra_meta") {
        conclusoes.push(args);
        return { data: null, error: null };
      }
      return { data: "token-decifrado", error: null };
    },
  };
}

const evento = (tipo: string, payload: Linha = {}): EventRow => ({
  id: "evt",
  organization_id: ORG,
  event_type: tipo,
  entity_kind: "crm_lead",
  entity_id: LEAD,
  payload,
  metadata: {},
  consumed_by: [],
  attempts: 0,
  created_at: new Date().toISOString(),
});
/** Como o banco o emite: a entidade é a venda, e o negócio vem no payload. */
const daVenda = (): EventRow => ({
  ...evento("ad_conversion.retry_requested", { event_name: CHAVE, lead_id: LEAD }),
  entity_kind: "crm_lead_venda",
  entity_id: VENDA,
});

beforeAll(async () => {
  servidor = createServer((req, res) => {
    let corpo = "";
    req.on("data", (parte) => (corpo += parte));
    req.on("end", () => {
      recebidos.push(...(JSON.parse(corpo) as { data: EventoRecebido[] }).data);
      res.writeHead(resposta.status, { "content-type": "application/json" });
      res.end(resposta.corpo);
    });
  });
  await new Promise<void>((pronto) => servidor.listen(0, "127.0.0.1", pronto));
  vi.stubEnv("META_ADS_GRAPH_BASE_URL", `http://127.0.0.1:${(servidor.address() as AddressInfo).port}`);
});
afterAll(async () => {
  vi.unstubAllEnvs();
  await new Promise((pronto) => servidor.close(pronto));
});

beforeEach(() => {
  recebidos = [];
  resposta = { status: 200, corpo: '{"events_received":1}' };
  livro = {};
  pedidos = [];
  conclusoes = [];
  reserva = {
    acao: "enviar",
    evento: CHAVE,
    evento_id: `${VENDA}:Purchase`,
    valor_cents: 30_000,
    moeda: "USD",
    ocorrido_em: new Date(Date.now() - 2 * DIA).toISOString(),
    repetir: false,
    token: "tentativa-1",
  };
  lead = { id: LEAD, status: "open", value_cents: 30_000, currency: "USD", closed_at: null, contact_id: "c" };
  contato = {
    phone_number: "+5511988887777",
    source_metadata: { ad_platform: "meta_ads", ad_source_id: "CLIQUE" },
  };
  conexao = { dataset_id: "123", access_token_encrypted: "\\xde", test_event_code: null, enabled: true };
  vi.mocked(createAdminClient).mockReturnValue(banco() as never);
});

describe("a venda registrada sai como compra", () => {
  it("negócio aberto: um Purchase, com o valor, a moeda, o dia e o id que o banco reservou", async () => {
    expect(await conversaoDeVendaHandler.handle(daVenda())).toMatchObject({ status: "ok" });
    expect(recebidos).toHaveLength(1);
    expect(recebidos[0]).toMatchObject({
      event_name: "Purchase",
      event_id: `${VENDA}:Purchase`,
      event_time: Math.floor(Date.parse(String(reserva.ocorrido_em)) / 1000),
      custom_data: { value: 300, currency: "USD" },
    });
    expect(conclusoes).toEqual([expect.objectContaining({ p_evento: CHAVE, p_status: "sent", p_soltar: false, p_token: "tentativa-1" })]);
  });

  it("confere antes, reserva logo antes de sair, e nunca envia sem reserva", async () => {
    await conversaoDeVendaHandler.handle(daVenda());
    expect(pedidos.map((p) => [p.p_venda, p.p_reservar, p.jaRecebidos])).toEqual([
      [VENDA, false, 0],
      [VENDA, true, 0],
    ]);
    pedidos = [];
    conexao!.enabled = false;
    expect((await conversaoDeVendaHandler.handle(daVenda())).detail).toBe("conexao_desabilitada");
    expect(pedidos.map((p) => p.p_reservar)).toEqual([false]);
    expect(livro[CHAVE]).toMatchObject({ status: "skipped", reason: "conexao_desabilitada", value_cents: 30_000 });
    expect(recebidos).toHaveLength(1);
  });

  it("a reserva leva o conjunto de dados que vai receber, e nunca o token", async () => {
    await conversaoDeVendaHandler.handle(daVenda());
    expect(pedidos.map((p) => p.p_destino)).toEqual([undefined, "123"]);
    expect(JSON.stringify(pedidos)).not.toContain("token-decifrado");
  });

  it("os outros consumidores do mesmo evento não o pegam", async () => {
    for (const h of [conversaoDeEtapaMetaHandler, conversaoDeNascimentoMetaHandler, conversaoDeQualificacaoHandler])
      expect((await h.handle(daVenda())).detail).toMatch(/^(outro_evento|entidade_invalida)$/);
    expect(recebidos).toHaveLength(0);
  });
});

describe("a reserva só é solta quando a Meta com certeza não recebeu", () => {
  const depoisDe = async (status: number, corpo: string) => {
    conclusoes = [];
    resposta = { status, corpo };
    const r = await conversaoDeVendaHandler.handle(daVenda());
    return [r.status, conclusoes[0]!.p_status, conclusoes[0]!.p_soltar];
  };

  it("5xx e aceite sem confirmação: incerto, a reserva fica", async () => {
    expect(await depoisDe(503, "fora")).toEqual(["retry", "skipped", false]);
    expect(await depoisDe(200, "{}")).toEqual(["retry", "skipped", false]);
  });

  it("token vencido e limite de chamadas: não recebeu, o valor volta a faltar", async () => {
    expect(await depoisDe(400, '{"error":{"code":190,"message":"token"}}')).toEqual(["skipped", "error", true]);
    expect(await depoisDe(429, "calma")).toEqual(["retry", "skipped", true]);
  });

  it("a recusa de uma repetição não prova nada sobre a primeira tentativa", async () => {
    reserva.repetir = true;
    expect(await depoisDe(400, '{"error":{"code":190,"message":"token"}}')).toEqual(["skipped", "error", false]);
  });

  it("modo de teste nunca conta como enviado", async () => {
    conexao!.test_event_code = "TEST1";
    expect(await depoisDe(200, '{"events_received":1}')).toEqual(["skipped", "skipped", true]);
    expect(await depoisDe(503, "fora")).toEqual(["retry", "skipped", true]);
  });
});

describe("quem não vai, e por quê", () => {
  it("o que o banco já decidiu (antiga, excluída, coberta) sai sem envio", async () => {
    for (const acao of ["venda_antiga", "venda_excluida", "ja_contada_no_ganho", "moeda_trocada", "envio_sem_confirmacao"]) {
      reserva = { acao };
      expect((await conversaoDeVendaHandler.handle(daVenda())).detail).toBe(acao);
    }
    expect(recebidos).toHaveLength(0);
  });

  it("sem origem de anúncio nada é gravado; com a linha pendente (anonimizado depois), ela diz por quê", async () => {
    contato = { phone_number: null, source_metadata: {} };
    expect((await conversaoDeVendaHandler.handle(daVenda())).detail).toBe("sem_atribuicao");
    expect(livro).toEqual({});
    livro[CHAVE] = { status: "skipped", reason: "na_fila", value_cents: 30_000 };
    await conversaoDeVendaHandler.handle(daVenda());
    expect(livro[CHAVE]).toMatchObject({ status: "skipped", reason: "sem_atribuicao", value_cents: 30_000 });
    expect(recebidos).toHaveLength(0);
  });

  it("contato do Google: a venda não vai a lugar nenhum; o Ganho segue como hoje", async () => {
    contato.source_metadata = { ad_platform: "google_ads", ad_source_id: "G1" };
    expect((await conversaoDeVendaHandler.handle(daVenda())).detail).toBe("venda_so_para_a_meta");
    expect(livro).toEqual({});
  });
});

describe("o Ganho", () => {
  const ganho = (tipo = "lead.won") => {
    lead = { ...lead, status: "won", closed_at: new Date().toISOString() };
    return conversaoDeVendaHandler.handle(evento(tipo));
  };

  it("a segunda parte sai com id próprio: a Meta não a descarta como repetida", async () => {
    livro.Purchase = { status: "sent", platform: "meta_ads", value_cents: 100_000 };
    reserva = { ...reserva, evento: "Purchase:2", evento_id: `${LEAD}:Purchase:2` };
    await ganho();
    expect(recebidos).toHaveLength(1);
    expect(recebidos[0]).toMatchObject({ event_id: `${LEAD}:Purchase:2`, custom_data: { value: 300 } });
    expect(conclusoes[0]).toMatchObject({ p_evento: "Purchase:2", p_status: "sent" });
  });

  it("nada a enviar: coberto pelas vendas, ou já enviado", async () => {
    for (const acao of ["ja_enviado_nas_vendas", "ja_enviada"]) {
      reserva = { acao };
      expect((await ganho()).detail).toBe(acao);
    }
    expect(recebidos).toHaveLength(0);
  });

  it("enviado ao Google não abre segunda parte", async () => {
    livro.Purchase = { status: "sent", platform: "google_ads" };
    expect((await ganho()).detail).toBe("ja_enviada");
    expect(pedidos).toEqual([]);
  });

  it("negócio reaberto com envio à Meta no livro: quem decide é o banco, e a resposta pendente se resolve", async () => {
    livro.Purchase = { status: "skipped", platform: "meta_ads", reason: "nova_tentativa_agendada" };
    reserva = { ...reserva, evento: "Purchase", evento_id: `${LEAD}:Purchase`, repetir: true };
    expect((await conversaoDeVendaHandler.handle(evento("ad_conversion.retry_requested", { event_name: "Purchase" }))).status).toBe("ok");
    expect(recebidos[0]).toMatchObject({ event_id: `${LEAD}:Purchase` });
    livro.Purchase = { status: "skipped", platform: "google_ads" };
    expect((await conversaoDeVendaHandler.handle(evento("lead.stage_changed"))).detail).toBe("nao_e_ganho");
  });

  it("etapa mudou com o negócio aberto e com venda: não é Ganho, nada sai", async () => {
    expect((await conversaoDeVendaHandler.handle(evento("lead.stage_changed"))).detail).toBe("nao_e_ganho");
    expect(recebidos).toHaveLength(0);
  });
});
