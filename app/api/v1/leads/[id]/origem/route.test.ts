/**
 * GET /api/v1/leads/[id]/origem — isolamento entre organizações e a mensagem de abertura.
 *
 * O banco falso abaixo guarda linhas de DUAS organizações e só devolve o que casa
 * com TODOS os filtros `eq` da consulta (inclusive `organization_id`), como faria
 * a consulta real sem depender da RLS. O que se prova:
 *
 *  - a org B não lê a origem do negócio da org A (404, e nenhuma leitura de
 *    mensagem ou contato da org A acontece);
 *  - um negócio da org A cujo `contact_id` aponta um contato da org B não traz a
 *    origem daquele contato;
 *  - a mensagem que abriu o negócio (conversa do registro de nascimento) dá o
 *    anúncio POR NEGÓCIO, à frente do primeiro toque do contato;
 *  - contato anonimizado não mostra origem;
 *  - campo não público só sai para administrador, nos campos do negócio e também
 *    no `source_metadata` do negócio e do contato (que o rastreio lê pela mesma chave);
 *  - o conjunto de chaves restritas é o da organização (definições + funis);
 *  - contato pessoal é 404 e anonimizado é `vazio`, sem ler mais nada;
 *  - o teto por usuário devolve 429.
 */
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

type Linha = Record<string, unknown>;

const ORG_A = "aaaaaaaa-0000-4000-8000-00000000000a";
const ORG_B = "bbbbbbbb-0000-4000-8000-00000000000b";
const LEAD_A = "11111111-1111-4111-8111-111111111111";
const CONTATO_A = "22222222-2222-4222-8222-222222222222";
const CONTATO_B = "33333333-3333-4333-8333-333333333333";
const CONVERSA_A = "44444444-4444-4444-8444-444444444444";

const estado = vi.hoisted(() => ({
  orgDaSessao: "",
  papel: "agent" as string,
  tabelas: {} as Record<string, Linha[]>,
  consultas: [] as Array<{ tabela: string; eq: Record<string, unknown> }>,
  hierarquia: vi.fn(async () => null),
  rateLimitPermite: true,
  falhaNasChaves: false,
  limite: vi.fn(),
}));

vi.mock("@/lib/ai/dispatcher/rate-limit", () => ({
  checkRateLimit: async (bucket: string, limit: number, windowSec: number) => {
    estado.limite(bucket, limit, windowSec);
    return { allowed: estado.rateLimitPermite, count: 1, limit, window_sec: windowSec, window_start: 0 };
  },
}));

vi.mock("@/lib/auth/require-role", () => ({
  requireRole: async () => ({
    ok: true,
    user: { id: "user-1", idioma: "pt-BR" },
    org: { orgId: estado.orgDaSessao, role: estado.papel },
  }),
}));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => ({}) }));
vi.mock("@/lib/logger", () => ({ logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn() } }));
vi.mock("@/lib/plataformas-de-anuncio/hierarquia-do-contato", () => ({
  resolverHierarquiaDoContato: estado.hierarquia,
}));

vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    from(tabela: string) {
      const eq: Record<string, unknown> = {};
      const naoNulo: string[] = [];
      let lte: [string, string] | null = null;
      let gte: [string, string] | null = null;
      const q = {
        // Leituras de lista (chaves restritas): `await` direto, sem `maybeSingle`.
        then: (resolve: (v: { data: Linha[] | null; error: unknown }) => unknown) => {
          estado.consultas.push({ tabela, eq: { ...eq } });
          if (estado.falhaNasChaves) return resolve({ data: null, error: { message: "boom" } });
          const linhas = (estado.tabelas[tabela] ?? []).filter((l) =>
            Object.entries(eq).every(([c, v]) => l[c] === v),
          );
          return resolve({ data: linhas, error: null });
        },
        select: () => q,
        eq: (c: string, v: unknown) => ((eq[c] = v), q),
        not: (c: string) => (naoNulo.push(c), q),
        lte: (c: string, v: string) => ((lte = [c, v]), q),
        gte: (c: string, v: string) => ((gte = [c, v]), q),
        order: () => q,
        limit: () => q,
        maybeSingle: async () => {
          estado.consultas.push({ tabela, eq: { ...eq } });
          const linhas = (estado.tabelas[tabela] ?? []).filter((l) => {
            if (!Object.entries(eq).every(([c, v]) => l[c] === v)) return false;
            if (naoNulo.includes("metadata->anuncio") && !(l.metadata as Linha | undefined)?.anuncio) return false;
            if (lte && String(l[lte[0]]) > lte[1]) return false;
            if (gte && String(l[gte[0]]) < gte[1]) return false;
            return true;
          });
          return { data: linhas[0] ?? null, error: null };
        },
      };
      return q;
    },
  }),
}));

import { GET } from "./route";

async function pedir(leadId = LEAD_A) {
  const res = await GET(new NextRequest(`http://x/api/v1/leads/${leadId}/origem`), {
    params: Promise.resolve({ id: leadId }),
  });
  return { status: res.status, corpo: (await res.json()) as { data?: Record<string, unknown> } };
}

const NASCEU = "2026-12-10T12:00:05.000Z";

function semear(contatoDoNegocio = CONTATO_A, anonimizado = false) {
  estado.tabelas = {
    crm_leads: [
      {
        id: LEAD_A,
        organization_id: ORG_A,
        contact_id: contatoDoNegocio,
        created_at: NASCEU,
        // Cópia do contato feita no nascimento: não pode passar por dado do negócio.
        source_metadata: { ad_platform: "meta_ads", ad_id: "111", ad_title: "Anúncio A" },
        custom_fields: { utm_source: "ig", utm_term: "segredo" },
      },
    ],
    crm_pipelines: [
      {
        organization_id: ORG_A,
        settings: {
          fields: [
            { key: "utm_source", label: "utm_source", type: "text" },
            { key: "utm_term", label: "utm_term", type: "text", publico: false },
          ],
        },
      },
    ],
    custom_field_definitions: [],
    contacts: [
      {
        id: CONTATO_A,
        organization_id: ORG_A,
        is_anonymized: anonimizado,
        source_metadata: { ad_platform: "meta_ads", ad_id: "111", ad_title: "Anúncio A", ad_source_id: "clique-A" },
      },
      {
        id: CONTATO_B,
        organization_id: ORG_B,
        is_anonymized: false,
        source_metadata: { ad_platform: "meta_ads", ad_id: "999", ad_title: "Anúncio da org B" },
      },
    ],
    crm_lead_activities: [
      {
        lead_id: LEAD_A,
        organization_id: ORG_A,
        type: "lead_created",
        source_module: "canal.ingest",
        source_id: CONVERSA_A,
      },
    ],
    messages: [
      {
        organization_id: ORG_A,
        conversation_id: CONVERSA_A,
        direction: "inbound",
        created_at: "2026-12-10T12:00:04.000Z",
        metadata: {
          anuncio: { titulo: "Anúncio B", ad_id: "222", midia: "video", rede: "instagram" },
          meta_ctwa_message_v1: { ctwa_clid: "clique-B" },
        },
      },
    ],
  };
}

beforeEach(() => {
  estado.orgDaSessao = ORG_A;
  estado.papel = "agent";
  estado.consultas = [];
  estado.hierarquia.mockClear();
  estado.limite.mockClear();
  estado.rateLimitPermite = true;
  estado.falhaNasChaves = false;
  semear();
});

describe("GET /api/v1/leads/[id]/origem", () => {
  it("a org B não lê a origem do negócio da org A", async () => {
    estado.orgDaSessao = ORG_B;
    const { status, corpo } = await pedir();
    expect(status).toBe(404);
    expect(corpo.data).toBeUndefined();
    // Nada além do próprio negócio foi consultado, e sempre com a org da sessão.
    expect(estado.consultas.map((c) => c.tabela)).toEqual(["crm_leads"]);
    expect(estado.consultas[0]!.eq.organization_id).toBe(ORG_B);
  });

  it("toda leitura carrega a organização da sessão", async () => {
    await pedir();
    expect(estado.consultas.length).toBeGreaterThan(1);
    for (const c of estado.consultas) expect(c.eq.organization_id).toBe(ORG_A);
  });

  it("a mensagem que abriu o negócio vence o primeiro toque do contato", async () => {
    const { status, corpo } = await pedir();
    expect(status).toBe(200);
    expect(corpo.data!.anuncio).toMatchObject({
      de: "negocio",
      titulo: "Anúncio B",
      ad_id: "222",
      ctwa_clid: "clique-B",
      midia: "video",
      rede: "instagram",
    });
  });

  it("mensagem com anúncio fora da janela antes do nascimento não é a de abertura", async () => {
    (estado.tabelas.messages![0] as Linha).created_at = "2026-12-10T11:00:00.000Z";
    const { corpo } = await pedir();
    expect(corpo.data!.anuncio).toMatchObject({ de: "contato", titulo: "Anúncio A", ctwa_clid: "clique-A" });
  });

  it("contato de OUTRA organização apontado pelo negócio não empresta a origem", async () => {
    estado.tabelas.messages = [];
    semear(CONTATO_B);
    estado.tabelas.messages = [];
    const { status, corpo } = await pedir();
    expect(status).toBe(200);
    expect(JSON.stringify(corpo.data)).not.toContain("org B");
    expect(JSON.stringify(corpo.data)).not.toContain("999");
    expect(corpo.data!.anuncio).toBeNull();
  });

  it("contato anonimizado não mostra origem do contato", async () => {
    semear(CONTATO_A, true);
    estado.tabelas.messages = [];
    const { corpo } = await pedir();
    expect(corpo.data!.anuncio).toBeNull();
  });

  it("campo não público dos campos do negócio só sai para administrador", async () => {
    const comoAtendente = await pedir();
    expect(comoAtendente.corpo.data!.rastreio).toMatchObject({ utm_source: "ig", utm_term: null });
    estado.papel = "admin";
    const comoAdmin = await pedir();
    expect(comoAdmin.corpo.data!.rastreio).toMatchObject({ utm_source: "ig", utm_term: "segredo" });
  });

  it("id que não é UUID é 404 sem ir ao banco", async () => {
    const { status } = await pedir("nao-e-uuid");
    expect(status).toBe(404);
    expect(estado.consultas).toHaveLength(0);
  });

  it("campo restrito no source_metadata do NEGÓCIO (webhook) não vaza para o agente, e o admin vê", async () => {
    (estado.tabelas.crm_leads![0] as Linha).custom_fields = {};
    (estado.tabelas.crm_leads![0] as Linha).source_metadata = { webhook_source_id: "w1", utm_term: "do-webhook" };
    estado.tabelas.messages = [];
    const comoAtendente = await pedir();
    expect(JSON.stringify(comoAtendente.corpo.data)).not.toContain("do-webhook");
    estado.papel = "admin";
    const comoAdmin = await pedir();
    expect(comoAdmin.corpo.data!.rastreio).toMatchObject({ de: "negocio", utm_term: "do-webhook" });
  });

  it("campo restrito só no source_metadata do CONTATO não vaza para o agente, e o admin vê", async () => {
    (estado.tabelas.crm_leads![0] as Linha).custom_fields = {};
    (estado.tabelas.crm_leads![0] as Linha).source_metadata = {};
    (estado.tabelas.contacts![0] as Linha).source_metadata = { utm_term: "do-contato", utm_source: "ig" };
    estado.tabelas.messages = [];
    const comoAtendente = await pedir();
    expect(JSON.stringify(comoAtendente.corpo.data)).not.toContain("do-contato");
    expect(comoAtendente.corpo.data!.rastreio).toMatchObject({ de: "contato", utm_source: "ig", utm_term: null });
    estado.papel = "admin";
    const comoAdmin = await pedir();
    expect(comoAdmin.corpo.data!.rastreio).toMatchObject({ de: "contato", utm_term: "do-contato" });
  });

  it("a restrição vem da definição da organização, mesmo sem marca no funil do negócio", async () => {
    estado.tabelas.crm_pipelines = [{ organization_id: ORG_A, settings: { fields: [] } }];
    estado.tabelas.custom_field_definitions = [{ organization_id: ORG_A, publico: false, key: "utm_term" }];
    const { corpo } = await pedir();
    expect(corpo.data!.rastreio).toMatchObject({ utm_source: "ig", utm_term: null });
  });

  it("chaves restritas ilegíveis: 500, nunca o valor", async () => {
    estado.falhaNasChaves = true;
    const { status, corpo } = await pedir();
    expect(status).toBe(500);
    expect(JSON.stringify(corpo)).not.toContain("segredo");
  });

  it("administrador não paga a leitura das chaves restritas", async () => {
    estado.papel = "admin";
    await pedir();
    expect(estado.consultas.map((c) => c.tabela)).not.toContain("custom_field_definitions");
  });

  it("contato pessoal: 404, sem ler mensagem nem plataforma", async () => {
    (estado.tabelas.contacts![0] as Linha).is_personal = true;
    const { status, corpo } = await pedir();
    expect(status).toBe(404);
    expect(corpo.data).toBeUndefined();
    expect(estado.consultas.map((c) => c.tabela)).not.toContain("messages");
    expect(estado.hierarquia).not.toHaveBeenCalled();
  });

  it("contato anonimizado: vazio, sem ler mensagem nem plataforma", async () => {
    semear(CONTATO_A, true);
    const { status, corpo } = await pedir();
    expect(status).toBe(200);
    expect(corpo.data).toMatchObject({ anuncio: null, rastreio: null, vazio: true });
    expect(estado.consultas.map((c) => c.tabela)).not.toContain("messages");
    expect(estado.hierarquia).not.toHaveBeenCalled();
  });

  it("teto por usuário esgotado: 429 com Retry-After, sem ir ao banco", async () => {
    estado.rateLimitPermite = false;
    const res = await GET(new NextRequest(`http://x/api/v1/leads/${LEAD_A}/origem`), {
      params: Promise.resolve({ id: LEAD_A }),
    });
    expect(res.status).toBe(429);
    expect(res.headers.get("Retry-After")).toBeTruthy();
    expect(estado.consultas).toHaveLength(0);
    expect(estado.limite.mock.calls[0]![0]).toContain("user-1");
  });
});
