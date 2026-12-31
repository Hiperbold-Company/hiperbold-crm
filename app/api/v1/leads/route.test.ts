// @vitest-environment node
/**
 * AVISO DE NEGÓCIO ABERTO DUPLICADO NA CRIAÇÃO (issue #1751) — AVISA E NÃO BLOQUEIA.
 *
 * ─── A régua que este teste protege ──────────────────────────────────────────
 *
 * A migration 0256 decidiu que um cliente PODE ter dois negócios abertos: "a
 * regra 'um aberto por contato' é do INGEST, não do CRM — e prendê-la no schema
 * a imporia a todos os caminhos". Por isso o POST /api/v1/leads NÃO recusa o
 * segundo negócio. O que ele faz é devolver na resposta
 * `meta.avisos: ["negocio_aberto_existente"]`, para quem criou poder mostrar o
 * aviso na tela com link para o que já existe.
 *
 * Duplicidade é uma tríade, e não um par: MESMO contato, MESMO funil e negócio
 * ABERTO. Os três casos abaixo separam as três arestas — tirar qualquer filtro
 * da consulta reprova um deles.
 *
 * O que NÃO está aqui: fusão de negócios (item 2 da proposta) exige a coluna
 * `crm_leads.is_merged_into`, que não existe — migration nova, fora da fatia.
 */

import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/impersonate/support", () => ({
  requireSupportWrite: vi.fn(async () => null),
}));
vi.mock("@/lib/auth/require-role", () => ({ requireRole: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({ createClient: vi.fn() }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: vi.fn() }));
// A criação em si é mockada: o que se prova aqui é o AVISO da resposta, não o
// INSERT — e sem este mock o teste precisaria de um dublê para sete tabelas.
vi.mock("./_handler", () => ({
  createLeadHandler: vi.fn(async () => ({ id: "lead-novo-0000" })),
}));

import { createLeadHandler } from "./_handler";
import { requireRole } from "@/lib/auth/require-role";
import { createAdminClient } from "@/lib/supabase/admin";
import { createClient } from "@/lib/supabase/server";

import { POST } from "./route";

const ORG = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const OUTRA_ORG = "ffffffff-ffff-4fff-8fff-ffffffffffff";
const USER = "11111111-1111-4111-8111-111111111111";
const FUNIL = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const FUNIL_OUTRO = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const ETAPA = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
const CONTATO = "22222222-2222-4222-8222-222222222222";

type Negocio = {
  id: string;
  title: string;
  organization_id: string;
  contact_id: string;
  pipeline_id: string;
  status: string;
};

function negocio(sobrescreve: Partial<Negocio> = {}): Negocio {
  return {
    id: "lead-ja-aberto",
    title: "Michelle — contrato antigo",
    organization_id: ORG,
    contact_id: CONTATO,
    pipeline_id: FUNIL,
    status: "open",
    ...sobrescreve,
  };
}

/**
 * Supabase de mentira que APENAS aplica os `.eq()` recebidos, como o
 * PostgREST: a linha volta só se casar com todos os filtros. É isto que faz do
 * teste um guard — apagar `.eq("pipeline_id", …)` do código muda o resultado da
 * consulta, e não só a leitura do código.
 */
function supabaseCom(negocios: Negocio[]) {
  const filtros: Array<{ tabela: string; coluna: string; valor: unknown }> = [];

  const cliente = {
    from(tabela: string) {
      const meus: Array<{ coluna: string; valor: unknown }> = [];
      const q = {
        select: () => q,
        eq: (coluna: string, valor: unknown) => {
          meus.push({ coluna, valor });
          filtros.push({ tabela, coluna, valor });
          return q;
        },
        limit: () => q,
        maybeSingle: async () => {
          const achado =
            negocios.find((n) =>
              meus.every((f) => (n as unknown as Record<string, unknown>)[f.coluna] === f.valor),
            ) ?? null;
          return { data: achado, error: null };
        },
      };
      return q;
    },
  };

  return { cliente: cliente as never, filtros };
}

function authOk() {
  vi.mocked(requireRole).mockResolvedValue({
    ok: true,
    user: { id: USER, idioma: "pt-BR" },
    org: { orgId: ORG },
  } as never);
}

function req(body: Record<string, unknown>) {
  return new NextRequest("http://localhost/api/v1/leads", {
    method: "POST",
    body: JSON.stringify(body),
    headers: { "content-type": "application/json" },
  });
}

function criarBody(sobrescreve: Record<string, unknown> = {}) {
  return {
    pipeline_id: FUNIL,
    stage_id: ETAPA,
    title: "Segundo negócio da Michelle",
    contact_id: CONTATO,
    source: "manual",
    ...sobrescreve,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  authOk();
});

describe("POST /api/v1/leads — aviso de negócio aberto duplicado", () => {
  it("mesmo contato E mesmo funil abertos → cria E devolve meta.avisos", async () => {
    const { cliente, filtros } = supabaseCom([negocio()]);
    vi.mocked(createClient).mockResolvedValue(cliente);

    const res = await POST(req(criarBody()));
    const body = await res.json();

    // Criou mesmo assim — a 0256 proíbe o bloqueio.
    expect(res.status).toBe(201);
    expect(createLeadHandler).toHaveBeenCalledTimes(1);
    expect(body.data).toMatchObject({ id: "lead-novo-0000" });

    // E avisou, com o negócio que já existe à mão (é ele que a tela linka).
    expect(body.meta.avisos).toEqual(["negocio_aberto_existente"]);
    expect(body.meta.negocio_aberto_existente).toMatchObject({
      id: "lead-ja-aberto",
      title: "Michelle — contrato antigo",
    });

    // A consulta é desta organização: sem o filtro, o aviso viria de dados de
    // outra empresa.
    expect(filtros).toContainEqual({ tabela: "crm_leads", coluna: "organization_id", valor: ORG });
  });

  it("mesmo contato ABERTO em OUTRO funil → cria SEM aviso", async () => {
    const { cliente } = supabaseCom([negocio({ pipeline_id: FUNIL_OUTRO })]);
    vi.mocked(createClient).mockResolvedValue(cliente);

    const res = await POST(req(criarBody()));
    const body = await res.json();

    expect(res.status).toBe(201);
    expect(createLeadHandler).toHaveBeenCalledTimes(1);
    // Sem `meta.avisos` nenhum — não existe `meta` nesta resposta.
    expect(body.meta?.avisos).toBeUndefined();
  });

  it("mesmo contato E mesmo funil, mas ENCERRADO → cria sem aviso", async () => {
    // Encerrado não é duplicidade: perder e tentar de novo é o fluxo normal
    // (issue #1538), e avisar ali ensinaria o operador a ignorar o aviso.
    const { cliente } = supabaseCom([negocio({ status: "lost" })]);
    vi.mocked(createClient).mockResolvedValue(cliente);

    const res = await POST(req(criarBody()));
    const body = await res.json();

    expect(res.status).toBe(201);
    expect(body.meta?.avisos).toBeUndefined();
  });

  it("negócio SEM contato → cria sem aviso (não há quem duplicar)", async () => {
    const { cliente, filtros } = supabaseCom([negocio()]);
    vi.mocked(createClient).mockResolvedValue(cliente);

    const res = await POST(req(criarBody({ contact_id: undefined })));
    const body = await res.json();

    expect(res.status).toBe(201);
    expect(body.meta?.avisos).toBeUndefined();
    // Sem contato nem a consulta roda: nada que perguntar ao banco.
    expect(filtros).toEqual([]);
  });

  it("contato de OUTRA organização → o aviso nunca cruza tenant", async () => {
    // A linha de outro tenant só casaria se `organization_id` não filtrasse.
    const { cliente } = supabaseCom([negocio({ organization_id: OUTRA_ORG })]);
    vi.mocked(createClient).mockResolvedValue(cliente);

    const res = await POST(req(criarBody()));
    const body = await res.json();

    expect(res.status).toBe(201);
    expect(body.meta?.avisos).toBeUndefined();
  });
});

// ─── #2547: NO "SÓ OS SEUS", O QUE O ATENDENTE CRIA É DELE ───────────────────
//
// Decisão do mantenedor (opção A). O INSERT em si está mockado: a régua de
// atribuição (`ownerPatchOrThrow`) e a policy do banco são medidas em
// `tests/invariants/atendente-cria-negocio-no-modo-own.test.ts`. Aqui se prova
// QUEM a rota manda como responsável, e quando.
describe("POST /api/v1/leads — responsável padrão do Atendente no modo 'own' (#2547)", () => {
  const COLEGA = "33333333-3333-4333-8333-333333333333";

  function papel(role: string) {
    vi.mocked(requireRole).mockResolvedValue({
      ok: true,
      user: { id: USER, idioma: "pt-BR" },
      org: { orgId: ORG, role },
    } as never);
  }

  /** Org com o `settings` dado; registra os filtros para provar a fonte do modo. */
  function orgCom(settings: Record<string, unknown> | null, erro: { message: string } | null = null, recebe = true) {
    const filtros: Array<{ tabela: string; coluna: string; valor: unknown }> = [];
    const admin = {
      from(tabela: string) {
        const q = {
          select: () => q,
          eq: (coluna: string, valor: unknown) => {
            filtros.push({ tabela, coluna, valor });
            return q;
          },
          maybeSingle: async () => ({ data: erro ? null : { settings, recebe_atendimento: recebe }, error: erro }),
        };
        return q;
      },
    };
    vi.mocked(createAdminClient).mockReturnValue(admin as never);
    return filtros;
  }

  function donoEnviado(): unknown {
    const chamada = vi.mocked(createLeadHandler).mock.calls[0];
    return (chamada?.[2] as { owner_user_id?: unknown }).owner_user_id;
  }

  beforeEach(() => {
    vi.mocked(createClient).mockResolvedValue(supabaseCom([]).cliente);
  });

  it("Atendente em 'own' sem responsável → o responsável é ele mesmo, lido da org do cookie", async () => {
    papel("agent");
    const filtros = orgCom({ visibility_mode: "own" });

    const res = await POST(req(criarBody()));

    expect(res.status).toBe(201);
    expect(donoEnviado()).toBe(USER);
    // A lista é o que o handler LEU, na ordem: o modo vem de `organizations`
    // (é isto que este caso prova) e o #2591 acrescenta a leitura da carteira
    // do contato — com os dois `.eq` de org junto, porque este client é
    // service-role e não tem RLS atrás.
    expect(filtros).toEqual([
      { tabela: "organizations", coluna: "id", valor: ORG },
      // Quem não recebe atendimento não vira o responsável (migration 1322).
      { tabela: "user_organizations", coluna: "organization_id", valor: ORG },
      { tabela: "user_organizations", coluna: "user_id", valor: USER },
      { tabela: "contacts", coluna: "id", valor: CONTATO },
      { tabela: "contacts", coluna: "organization_id", valor: ORG },
    ]);
  });

  it.each([{}, { owner_user_id: null }])("Atendente em 'own' que não recebe atendimento, com %j → 422 que diz o que fazer", async (dono) => {
    papel("agent");
    orgCom({ visibility_mode: "own" }, null, false);

    const res = await POST(req(criarBody(dono)));

    expect(res.status).toBe(422);
    expect((await res.json()).error.message).toBe(
      "Você não recebe atendimento. Peça a um gerente para criar o negócio.",
    );
    expect(createLeadHandler).not.toHaveBeenCalled();
  });

  it("Atendente em 'own' que não recebe, escolhendo um responsável → o pedido segue como veio (a regra do banco decide)", async () => {
    papel("agent");
    orgCom({ visibility_mode: "own" }, null, false);

    const res = await POST(req(criarBody({ owner_user_id: COLEGA })));

    expect(res.status).toBe(201);
    expect(donoEnviado()).toBe(COLEGA);
  });

  it("aviso do handler (responsável que não recebe) sai em meta.avisos", async () => {
    papel("manager");
    vi.mocked(createLeadHandler).mockImplementationOnce(async (_sb, ctx) => {
      ctx.avisos?.push("responsavel_nao_recebe_atendimento");
      return { id: "lead-novo-0000" } as never;
    });

    const res = await POST(req(criarBody({ contact_id: undefined })));

    expect((await res.json()).meta).toEqual({ avisos: ["responsavel_nao_recebe_atendimento"] });
  });

  it("Atendente em 'own' pedindo um COLEGA de responsável → o pedido segue como veio (a regra recusa)", async () => {
    papel("agent");
    orgCom({ visibility_mode: "own" });

    await POST(req(criarBody({ owner_user_id: COLEGA })));

    expect(donoEnviado()).toBe(COLEGA);
  });

  it("Atendente em 'own' mandando responsável null explícito → segue null (não é omissão)", async () => {
    papel("agent");
    orgCom({ visibility_mode: "own" });

    await POST(req(criarBody({ owner_user_id: null })));

    expect(donoEnviado()).toBeNull();
  });

  it("Atendente em 'own_and_unassigned' (o padrão) → cria sem responsável, como antes", async () => {
    papel("agent");
    orgCom({ visibility_mode: "own_and_unassigned" });

    await POST(req(criarBody()));

    expect(donoEnviado()).toBeUndefined();
  });

  it("Atendente em org sem visibility_mode gravado → padrão, sem responsável", async () => {
    papel("agent");
    orgCom({});

    await POST(req(criarBody()));

    expect(donoEnviado()).toBeUndefined();
  });

  it("Gerente em 'own' → cria como hoje, sem responsável e sem ler a org", async () => {
    papel("manager");
    orgCom({ visibility_mode: "own" });

    await POST(req(criarBody()));

    expect(donoEnviado()).toBeUndefined();
    expect(createAdminClient).not.toHaveBeenCalled();
  });

  it("leitura da org falha → recusa com 500, sem criar, e registra no log", async () => {
    papel("agent");
    orgCom(null, { message: "boom" });
    const erro = vi.spyOn(console, "error").mockImplementation(() => {});

    const res = await POST(req(criarBody()));

    expect(res.status).toBe(500);
    expect(await res.text()).not.toContain("boom");
    expect(createLeadHandler).not.toHaveBeenCalled();
    expect(erro.mock.calls.flat().join(" ")).toContain("leitura do modo de visibilidade falhou");
    erro.mockRestore();
  });
});

describe("POST /api/v1/leads — a resposta recorta o campo restrito (1015)", () => {
  /** Supabase de mentira com as duas fontes das chaves restritas e a consulta do aviso. */
  function supabaseComRestrito() {
    const tabelas: Record<string, Array<Record<string, unknown>>> = {
      custom_field_definitions: [{ organization_id: ORG, key: "renda", publico: false }],
      crm_pipelines: [{ organization_id: ORG, settings: {} }],
      crm_leads: [],
    };
    return {
      from(tabela: string) {
        const meus: Array<[string, unknown]> = [];
        const linhas = () => (tabelas[tabela] ?? []).filter((l) => meus.every(([c, v]) => l[c] === v));
        const q = {
          select: () => q,
          eq: (c: string, v: unknown) => {
            meus.push([c, v]);
            return q;
          },
          limit: () => q,
          maybeSingle: async () => ({ data: linhas()[0] ?? null, error: null }),
          then: (resolve: (v: unknown) => unknown) => resolve({ data: linhas(), error: null }),
        };
        return q;
      },
    } as never;
  }

  function comPapel(role: string) {
    vi.mocked(requireRole).mockResolvedValue({
      ok: true,
      user: { id: USER, idioma: "pt-BR" },
      org: { orgId: ORG, role },
    } as never);
  }

  beforeEach(() => {
    vi.mocked(createLeadHandler).mockResolvedValue({
      id: "lead-novo-0000",
      custom_fields: { renda: "R$ 20 mil", cidade: "Recife" },
    } as never);
    vi.mocked(createClient).mockResolvedValue(supabaseComRestrito());
  });

  it("gerente não recebe de volta o valor restrito que acabou de gravar", async () => {
    comPapel("manager");
    const res = await POST(req(criarBody({ contact_id: undefined })));
    const body = await res.json();
    expect(res.status).toBe(201);
    expect(body.data.custom_fields).toEqual({ cidade: "Recife" });
  });

  it("admin recebe a linha inteira", async () => {
    comPapel("admin");
    const res = await POST(req(criarBody({ contact_id: undefined })));
    const body = await res.json();
    expect(res.status).toBe(201);
    expect(body.data.custom_fields).toEqual({ renda: "R$ 20 mil", cidade: "Recife" });
  });
});
