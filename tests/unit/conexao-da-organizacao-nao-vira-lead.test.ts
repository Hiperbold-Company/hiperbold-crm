/**
 * Mensagem de um contato cujo telefone é o de uma conexão de WhatsApp DA MESMA
 * organização (atendente que responde ao aviso, ou o número oficial que avisa)
 * fica gravada e visível, mas não abre negócio.
 *
 * Prova chamando `garantirLeadDaConversa` de verdade, com o admin client
 * dublado: a dublê grava os filtros pedidos a `channel_sessions` e responde pela
 * mesma regra do banco (organização, não arquivada, grafias do telefone).
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/logger", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));
vi.mock("@/lib/campanhas/origem-do-lead", () => ({
  origemDeCampanhaDaConversa: vi.fn(async () => null),
  marcaDaOrigem: vi.fn(() => ({ source: "campanha", source_metadata: {} })),
}));
vi.mock("@/lib/leads/activity-emitter", () => ({
  emitLeadActivity: vi.fn(async () => ({ ok: true })),
}));

import { garantirLeadDaConversa } from "@/lib/leads/nascimento-do-lead";

const ORG = "org-1";
const OUTRA_ORG = "org-2";

interface Conexao {
  organization_id: string;
  phone_number: string;
  archived_at: string | null;
}

interface Cena {
  telefoneDoContato: string;
  conexoes: Conexao[];
  leadAberto?: boolean;
  leituraFalha?: boolean;
  consultasAConexoes: Array<{ eq: Record<string, unknown>; in: string[] }>;
  nascimentos: number;
}

function adminFake(c: Cena) {
  const tabela = (name: string) => {
    const filtros: { eq: Record<string, unknown>; in: string[]; arquivadaFiltrada: boolean } = {
      eq: {},
      in: [],
      arquivadaFiltrada: false,
    };
    const chain: Record<string, unknown> = {};
    const passa = () => chain;
    chain.select = passa;
    chain.limit = passa;
    chain.order = passa;
    chain.eq = (col: string, v: unknown) => {
      filtros.eq[col] = v;
      return chain;
    };
    chain.is = (col: string) => {
      if (col === "archived_at") filtros.arquivadaFiltrada = true;
      return chain;
    };
    chain.in = (_col: string, v: string[]) => {
      filtros.in = v;
      return chain;
    };
    // `await` da consulta de contagem de channel_sessions.
    chain.then = (resolve: (v: unknown) => unknown) => {
      if (name !== "channel_sessions") return resolve({ data: null, error: null });
      c.consultasAConexoes.push({ eq: filtros.eq, in: filtros.in });
      if (c.leituraFalha) return resolve({ count: null, error: { message: "boom" } });
      const n = c.conexoes.filter(
        (x) =>
          (filtros.eq.organization_id === undefined || x.organization_id === filtros.eq.organization_id) &&
          (!filtros.arquivadaFiltrada || x.archived_at === null) &&
          filtros.in.includes(x.phone_number),
      ).length;
      return resolve({ count: n, error: null });
    };
    chain.maybeSingle = () => {
      if (name === "contacts")
        return Promise.resolve({
          data: {
            is_blocked: false,
            is_personal: false,
            display_name: "Atendente",
            name: "Atendente",
            phone_number: c.telefoneDoContato,
            source: null,
            source_metadata: null,
            first_service_at: null,
            tags: [],
          },
          error: null,
        });
      if (name === "organizations") return Promise.resolve({ data: { settings: {} }, error: null });
      if (name === "crm_leads")
        return Promise.resolve({ data: c.leadAberto ? { id: "lead-aberto" } : null, error: null });
      if (name === "crm_pipelines") return Promise.resolve({ data: { id: "funil" }, error: null });
      if (name === "crm_stages") return Promise.resolve({ data: { id: "etapa-1" }, error: null });
      return Promise.resolve({ data: null, error: null });
    };
    return chain;
  };
  return {
    from: (n: string) => tabela(n),
    rpc: async (fn: string) => {
      if (fn === "fn_nascer_lead_da_conversa") {
        c.nascimentos += 1;
        return { data: "lead-novo", error: null };
      }
      return { data: null, error: null };
    },
  } as never;
}

function cena(p: Partial<Cena> = {}): Cena {
  return {
    telefoneDoContato: "+13525550155",
    conexoes: [{ organization_id: ORG, phone_number: "+13525550155", archived_at: null }],
    consultasAConexoes: [],
    nascimentos: 0,
    ...p,
  };
}

const DADOS = { organizationId: ORG, contactId: "c-1", conversationId: "conv-1", nomeDoContato: "Tati" };

beforeEach(() => vi.clearAllMocks());

describe("telefone de conexão da própria organização não vira negócio", () => {
  it("com '+' no contato e na conexão → não nasce, motivo conexao_da_organizacao", async () => {
    const c = cena();
    const r = await garantirLeadDaConversa(adminFake(c), DADOS);
    expect(r).toMatchObject({ criado: false, motivo: "conexao_da_organizacao" });
    expect(c.nascimentos).toBe(0);
  });

  it("contato sem '+' casa com conexão gravada com '+', e o contrário", async () => {
    const a = cena({ telefoneDoContato: "13525550155" });
    expect(await garantirLeadDaConversa(adminFake(a), DADOS)).toMatchObject({ motivo: "conexao_da_organizacao" });
    const b = cena({
      conexoes: [{ organization_id: ORG, phone_number: "13525550155", archived_at: null }],
    });
    expect(await garantirLeadDaConversa(adminFake(b), DADOS)).toMatchObject({ motivo: "conexao_da_organizacao" });
  });

  it("variante brasileira com e sem o 9 casa", async () => {
    const com9 = cena({
      telefoneDoContato: "+5535991485627",
      conexoes: [{ organization_id: ORG, phone_number: "+553591485627", archived_at: null }],
    });
    expect(await garantirLeadDaConversa(adminFake(com9), DADOS)).toMatchObject({ motivo: "conexao_da_organizacao" });
    const sem9 = cena({
      telefoneDoContato: "+553591485627",
      conexoes: [{ organization_id: ORG, phone_number: "+5535991485627", archived_at: null }],
    });
    expect(await garantirLeadDaConversa(adminFake(sem9), DADOS)).toMatchObject({ motivo: "conexao_da_organizacao" });
  });

  it("a consulta filtra organization_id da organização da conversa", async () => {
    const c = cena();
    await garantirLeadDaConversa(adminFake(c), DADOS);
    expect(c.consultasAConexoes).toHaveLength(1);
    expect(c.consultasAConexoes[0]?.eq).toMatchObject({ organization_id: ORG });
  });
});

describe("os casos em que o negócio nasce", () => {
  it("conexão de OUTRA organização não conta", async () => {
    const c = cena({ conexoes: [{ organization_id: OUTRA_ORG, phone_number: "+13525550155", archived_at: null }] });
    const r = await garantirLeadDaConversa(adminFake(c), DADOS);
    expect(r).toMatchObject({ criado: true });
    expect(c.nascimentos).toBe(1);
  });

  it("conexão arquivada não conta", async () => {
    const c = cena({
      conexoes: [{ organization_id: ORG, phone_number: "+13525550155", archived_at: "2026-01-01T00:00:00Z" }],
    });
    expect(await garantirLeadDaConversa(adminFake(c), DADOS)).toMatchObject({ criado: true });
  });

  it("leitura das conexões falha → o card nasce (fail-open)", async () => {
    const c = cena({ leituraFalha: true });
    expect(await garantirLeadDaConversa(adminFake(c), DADOS)).toMatchObject({ criado: true });
    expect(c.nascimentos).toBe(1);
  });

  it("telefone que não é de conexão nenhuma → nasce", async () => {
    const c = cena({ telefoneDoContato: "+5511988887777" });
    expect(await garantirLeadDaConversa(adminFake(c), DADOS)).toMatchObject({ criado: true });
  });
});

describe("negócio já aberto", () => {
  it("devolve ja_existe sem consultar as conexões", async () => {
    const c = cena({ leadAberto: true });
    const r = await garantirLeadDaConversa(adminFake(c), DADOS);
    expect(r).toMatchObject({ criado: false, motivo: "ja_existe" });
    expect(c.consultasAConexoes).toHaveLength(0);
  });
});
