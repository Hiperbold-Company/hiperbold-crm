/**
 * A venda registrada vai à Meta como compra (1311). A Meta aqui é um servidor HTTP de verdade, que guarda o
 * que recebeu: o que se afirma é o corpo que chegou. A CONTA do valor é do banco e tem prova própria em
 * `tests/invariants/venda-registrada-vai-a-meta.test.ts`; aqui ela entra pronta.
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
let aoReceber: () => void;

let lead: Linha;
let contato: Linha;
let conexao: Linha | null;
let venda: Linha | null;
/** O livro-razão, uma linha por evento, como o índice único do banco. */
let livro: Record<string, Linha>;
let conta: { valor_cents: number | null; aguardar: boolean; coberto_por_vendas?: boolean };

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
            crm_leads: lead,
            contacts: contato,
            ad_platform_connections: conexao,
            crm_lead_vendas: venda && venda.id === filtros.id ? venda : null,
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
    rpc: async (nome: string) =>
      nome === "fn_valor_a_enviar_da_compra"
        ? { data: conta, error: null }
        : { data: "token-decifrado", error: null },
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
const daVenda = () => evento("ad_conversion.retry_requested", { event_name: CHAVE });

beforeAll(async () => {
  servidor = createServer((req, res) => {
    let corpo = "";
    req.on("data", (parte) => (corpo += parte));
    req.on("end", () => {
      recebidos.push(...(JSON.parse(corpo) as { data: EventoRecebido[] }).data);
      aoReceber();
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
  aoReceber = () => {};
  livro = {};
  conta = { valor_cents: 30_000, aguardar: false };
  lead = { id: LEAD, status: "open", value_cents: 30_000, currency: "USD", closed_at: null, contact_id: "c" };
  contato = {
    phone_number: "+5511988887777",
    source_metadata: { ad_platform: "meta_ads", ad_source_id: "CLIQUE" },
  };
  conexao = { dataset_id: "123", access_token_encrypted: "\\xde", test_event_code: null, enabled: true };
  venda = {
    id: VENDA,
    valor_cents: 30_000,
    vendida_em: new Date(Date.now() - 2 * DIA).toISOString(),
    created_at: new Date().toISOString(),
  };
  vi.mocked(createAdminClient).mockReturnValue(banco() as never);
});

describe("a venda registrada sai como compra", () => {
  it("negócio aberto: um Purchase, com o valor, a moeda, o dia e o id da venda", async () => {
    expect(await conversaoDeVendaHandler.handle(daVenda())).toMatchObject({ status: "ok" });
    expect(recebidos).toHaveLength(1);
    expect(recebidos[0]).toMatchObject({
      event_name: "Purchase",
      event_id: `${VENDA}:Purchase`,
      event_time: Math.floor(Date.parse(String(venda!.vendida_em)) / 1000),
      custom_data: { value: 300, currency: "USD" },
    });
    expect(livro[CHAVE]).toMatchObject({ status: "sent", value_cents: 30_000, event_id: `${VENDA}:Purchase` });
    expect(livro.Purchase).toBeUndefined();
  });

  it("a venda de hoje registrada de manhã não vai com hora no futuro", async () => {
    venda!.vendida_em = new Date(Date.now() + 3 * 60 * 60 * 1000).toISOString();
    await conversaoDeVendaHandler.handle(daVenda());
    expect(recebidos[0]!.event_time).toBeLessThanOrEqual(Math.floor(Date.now() / 1000));
  });

  it("falha e tenta de novo com o MESMO id; depois de enviada, repetir não envia", async () => {
    resposta = { status: 503, corpo: "fora" };
    expect((await conversaoDeVendaHandler.handle(daVenda())).status).toBe("retry");
    resposta = { status: 200, corpo: '{"events_received":1}' };
    expect((await conversaoDeVendaHandler.handle(daVenda())).status).toBe("ok");
    expect(await conversaoDeVendaHandler.handle(daVenda())).toMatchObject({ status: "skipped", detail: "ja_enviada" });
    expect(recebidos.map((e) => e.event_id)).toEqual([`${VENDA}:Purchase`, `${VENDA}:Purchase`]);
  });

  it("os outros consumidores do mesmo evento não o pegam", async () => {
    for (const h of [conversaoDeEtapaMetaHandler, conversaoDeNascimentoMetaHandler, conversaoDeQualificacaoHandler])
      expect(await h.handle(daVenda())).toMatchObject({ status: "skipped", detail: "outro_evento" });
    expect(recebidos).toHaveLength(0);
  });
});

describe("quem não vai, e por quê", () => {
  it("data com mais de 7 dias: não envia e o histórico diz o motivo", async () => {
    venda!.vendida_em = new Date(Date.now() - 8 * DIA).toISOString();
    expect((await conversaoDeVendaHandler.handle(daVenda())).detail).toBe("venda_antiga");
    expect(recebidos).toHaveLength(0);
    expect(livro[CHAVE]).toMatchObject({ status: "skipped", reason: "venda_antiga", value_cents: 30_000 });
  });

  it("excluída antes do envio: não sai", async () => {
    venda = null;
    expect((await conversaoDeVendaHandler.handle(daVenda())).detail).toBe("venda_excluida");
    expect(recebidos).toHaveLength(0);
  });

  it("excluída com o envio no ar: fica como enviada, e o histórico diz que não há estorno", async () => {
    aoReceber = () => (venda = null);
    await conversaoDeVendaHandler.handle(daVenda());
    expect(livro[CHAVE]).toMatchObject({ status: "sent", reason: "venda_excluida_apos_envio" });
  });

  it("sem origem de anúncio, ou anonimizado (a origem foi apagada): nada sai e nada é gravado", async () => {
    contato = { phone_number: null, source_metadata: {} };
    expect((await conversaoDeVendaHandler.handle(daVenda())).detail).toBe("sem_atribuicao");
    expect(recebidos).toHaveLength(0);
    expect(livro).toEqual({});
  });

  it("envio desligado: nada sai", async () => {
    conexao!.enabled = false;
    expect((await conversaoDeVendaHandler.handle(daVenda())).detail).toBe("conexao_desabilitada");
    expect(recebidos).toHaveLength(0);
  });

  it("contato do Google: a venda não vai a lugar nenhum; o Ganho segue como hoje", async () => {
    contato.source_metadata = { ad_platform: "google_ads", ad_source_id: "G1" };
    expect((await conversaoDeVendaHandler.handle(daVenda())).detail).toBe("venda_so_para_a_meta");
    expect(livro).toEqual({});
  });
});

describe("o Ganho e a venda não repetem valor", () => {
  const ganho = () => {
    lead = { ...lead, status: "won", closed_at: new Date().toISOString() };
    return conversaoDeVendaHandler.handle(evento("lead.won"));
  };

  it("Ganho com tudo coberto pelas vendas: não envia e não vira pendência", async () => {
    conta = { valor_cents: 0, aguardar: false, coberto_por_vendas: true };
    expect((await ganho()).detail).toBe("ja_enviado_nas_vendas");
    expect(recebidos).toHaveLength(0);
    expect(livro).toEqual({});
  });

  it("Ganho com parte coberta: envia só a diferença, com o id do negócio", async () => {
    lead.value_cents = 130_000;
    conta = { valor_cents: 100_000, aguardar: false };
    await ganho();
    expect(recebidos).toHaveLength(1);
    expect(recebidos[0]).toMatchObject({ event_id: `${LEAD}:Purchase`, custom_data: { value: 1000 } });
  });

  it("a venda que o Ganho já enviado cobre fica registrada, sem envio", async () => {
    conta = { valor_cents: 0, aguardar: false };
    expect((await conversaoDeVendaHandler.handle(daVenda())).detail).toBe("ja_contada_no_ganho");
    expect(recebidos).toHaveLength(0);
    expect(livro[CHAVE]).toMatchObject({ status: "skipped", reason: "ja_contada_no_ganho" });
  });

  it("a venda espera quando o Ganho está no meio do envio", async () => {
    conta = { valor_cents: 30_000, aguardar: true };
    const r = await conversaoDeVendaHandler.handle(daVenda());
    expect(r.status).toBe("retry");
    expect(recebidos).toHaveLength(0);
  });

  it("etapa mudou com o negócio aberto e com venda: não é Ganho, nada sai", async () => {
    expect((await conversaoDeVendaHandler.handle(evento("lead.stage_changed"))).detail).toBe("nao_e_ganho");
    expect(recebidos).toHaveLength(0);
  });
});
