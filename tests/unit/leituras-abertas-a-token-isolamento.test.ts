/**
 * LEITURAS ABERTAS A TOKEN `dsk_…` (Fase 11.9): setores, equipe atribuível, catálogo de produtos,
 * etiquetas de contato e etiquetas de conversa.
 *
 * A porta é a REAL (`autorizarAdministracao` → `resolveAuthDual`); só a borda é falsa: o autenticador
 * do token, a sessão e o banco. O banco falso APLICA os filtros (`eq`, `is`, `neq`): uma consulta sem
 * `organization_id` enxergaria as duas organizações e o teste reprovaria pelo dado, não só pelo filtro.
 *
 * Por rota, quatro provas:
 *  (a) token da organização B não lê nada de A — e toda consulta leva a organização do TOKEN;
 *  (b) "só os meus": nas rotas que somam dado com dono (etiquetas, que vêm de negócios e conversas),
 *      a chave abaixo de gerente numa empresa em visibilidade `own` é recusada (403) antes de ler.
 *      Setor, equipe atribuível e catálogo não têm dono por atendente — ali (b) não se aplica, e o
 *      teste fixa essa decisão (a chave `agent` lê);
 *  (c) sem token e sem cookie: 401;
 *  (d) nenhuma escrita foi aberta: o POST com Bearer e sem cookie leva 401, e os sub-caminhos seguem
 *      fora de `PUBLIC_PATHS`.
 */
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { checkRateLimit } from "@/lib/ai/dispatcher/rate-limit";
import { isPublicPath } from "@/lib/auth/public-paths";
import { limitesComCacheCurto } from "@/lib/billing/planos/limites-com-cache-curto";
import { moduloLigado } from "@/lib/instalacao/modulos";
import { createClient } from "@/lib/supabase/server";
import { requireRole } from "@/lib/auth/require-role";
import type { Role } from "@/lib/auth/types";
import { validateBearerToken } from "@/lib/mcp/auth";
import { createAdminClient } from "@/lib/supabase/admin";

vi.mock("@/lib/billing/planos/limites-com-cache-curto", () => ({
  limitesComCacheCurto: vi.fn(async () => ({ limites: {}, leituraFalhou: false })),
}));
vi.mock("@/lib/auth/require-role", () => ({ requireRole: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({ createClient: vi.fn() }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: vi.fn() }));
vi.mock("@/lib/instalacao/modulos", () => ({ moduloLigado: vi.fn(async () => true) }));
vi.mock("@/lib/impersonate/support", () => ({ requireSupportWrite: vi.fn(async () => null) }));
vi.mock("@/lib/ai/dispatcher/rate-limit", () => ({
  checkRateLimit: vi.fn(async () => ({ allowed: true })),
  peekRateLimit: vi.fn(async () => 0),
  devolverRateLimit: vi.fn(async () => undefined),
}));
vi.mock("@/lib/audit", () => ({
  audit: vi.fn(async () => undefined),
  isServiceRoleConfigured: () => true,
}));
vi.mock("@/lib/mcp/auth", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/lib/mcp/auth")>();
  return { ...real, validateBearerToken: vi.fn() };
});

const ORG_A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const ORG_B = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const TOKEN_ID = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const DONO = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
const USER_A = "a1a1a1a1-0000-4000-8000-000000000001";
const USER_B = "b1b1b1b1-0000-4000-8000-000000000001";

type Linha = Record<string, unknown>;

/** As duas organizações, com um registro de cada coisa que as rotas leem. B está em "só os meus". */
function tabelas(): Record<string, Linha[]> {
  return {
    organizations: [
      { id: ORG_A, settings: { canonical_conversation_tags: ["segredo-a"] } },
      { id: ORG_B, settings: { visibility_mode: "own", canonical_conversation_tags: ["semente-b"] } },
    ],
    attendant_sectors: [
      { id: "setor-a", organization_id: ORG_A, name: "Setor de A" },
      { id: "setor-b", organization_id: ORG_B, name: "Setor de B" },
    ],
    attendant_sector_members: [
      { organization_id: ORG_A, sector_id: "setor-a", user_id: USER_A },
      { organization_id: ORG_B, sector_id: "setor-b", user_id: USER_B },
    ],
    user_organizations: [
      { organization_id: ORG_A, user_id: USER_A, role: "agent", revoked_at: null },
      { organization_id: ORG_B, user_id: USER_B, role: "agent", revoked_at: null },
    ],
    catalog_products: [
      { id: "produto-a", organization_id: ORG_A, nome: "Produto de A", custo_cents: 4242 },
      { id: "produto-b", organization_id: ORG_B, nome: "Produto de B", custo_cents: 4343 },
    ],
    contacts: [
      { id: "contato-a", organization_id: ORG_A, tags: ["etiqueta-a"] },
      { id: "contato-b", organization_id: ORG_B, tags: ["etiqueta-b"] },
    ],
    conversations: [
      { id: "conversa-a", organization_id: ORG_A, tags: ["conversa-a"] },
      { id: "conversa-b", organization_id: ORG_B, tags: ["conversa-b"] },
    ],
  };
}

/** Banco falso que FILTRA de verdade e registra a organização de cada consulta. */
function bancoFalso() {
  const dados = tabelas();
  const consultas: Array<{ tabela: string; filtros: Record<string, unknown>; colunas?: string }> = [];
  const rpcs: Array<{ nome: string; args: Record<string, unknown> }> = [];
  const from = (tabela: string) => {
    const filtros: Record<string, unknown> = {};
    const predicados: Array<(l: Linha) => boolean> = [];
    let limite: number | undefined;
    let contar = false;
    let colunas: string | undefined;
    // O catálogo PROJETA as colunas pedidas (as outras tabelas devolvem a linha inteira): a prova do
    // custo é pelo dado, não só pela string do `select`.
    const projetar = (l: Linha): Linha =>
      tabela === "catalog_products" && colunas
        ? Object.fromEntries(colunas.split(",").map((c) => c.trim()).filter((c) => c in l).map((c) => [c, l[c]]))
        : { ...l };
    const executar = (uma = false) => {
      consultas.push({ tabela, filtros: { ...filtros }, colunas });
      let linhas = (dados[tabela] ?? []).filter((l) => predicados.every((p) => p(l))).map(projetar);
      if (limite !== undefined) linhas = linhas.slice(0, limite);
      if (uma) return { data: linhas[0] ?? null, error: null };
      return { data: linhas, error: null, count: contar ? linhas.length : null };
    };
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const chain: any = {
      select: (c?: string, o?: { count?: string }) => ((colunas = c), (contar = !!o?.count), chain),
      eq: (c: string, v: unknown) => ((filtros[c] = v), predicados.push((l) => l[c] === v), chain),
      is: (c: string, v: unknown) => (predicados.push((l) => (l[c] ?? null) === v), chain),
      neq: (c: string, v: unknown) => (
        predicados.push((l) =>
          v === "{}" ? Array.isArray(l[c]) && (l[c] as unknown[]).length > 0 : l[c] !== v,
        ),
        chain
      ),
      or: () => chain,
      order: () => chain,
      limit: (n: number) => ((limite = n), chain),
      range: async () => executar(),
      maybeSingle: async () => executar(true),
      single: async () => executar(true),
      then: (ok: (v: unknown) => unknown, ko?: (e: unknown) => unknown) =>
        Promise.resolve(executar()).then(ok, ko),
    };
    return chain;
  };
  // As duas funções filtram por `p_org` no corpo (última definição no baseline); aqui fazem o mesmo.
  const rpc = async (nome: string, args: Record<string, unknown>) => {
    rpcs.push({ nome, args });
    const daOrg = (t: string) => (dados[t] ?? []).filter((l) => l.organization_id === args.p_org);
    if (nome === "fn_tags_de_conversa_em_uso") {
      return { data: daOrg("conversations").flatMap((c) => (c.tags as string[]).map((tag) => ({ tag }))), error: null };
    }
    if (nome === "fn_vocabulario_de_tags_pagina") {
      const items = [...daOrg("contacts"), ...daOrg("conversations")].flatMap((l) =>
        (l.tags as string[]).map((tag) => ({ tag, cor: null, descricao: null, contatos: 1, leads: 0, conversas: 0, regras: 0 })),
      );
      return { data: { items, total: items.length }, error: null };
    }
    return { data: null, error: { message: `rpc ${nome} não esperada` } };
  };
  const auth = {
    admin: {
      getUserById: async (id: string) => ({
        data: { user: { user_metadata: { full_name: id === USER_A ? "Pessoa de A" : "Pessoa de B" } } },
        error: null,
      }),
    },
  };
  return { from, rpc, auth, consultas, rpcs };
}

function comoToken(org: string, role: Role, scopes: string[] = ["mcp:read"]) {
  vi.mocked(validateBearerToken).mockResolvedValue({
    organizationId: org,
    role,
    actor: { type: "api_token", id: TOKEN_ID, role },
    apiTokenId: TOKEN_ID,
    scopes: [...scopes, `role:${role}`],
    createdBy: DONO,
  } as never);
}

const comBearer = (url: string, init: { method?: string; body?: string } = {}) =>
  new NextRequest(url, { ...init, headers: { authorization: "Bearer dsk_teste_segredo" } });
const semNada = (url: string) => new NextRequest(url);

interface Rota {
  nome: string;
  caminho: string;
  carregar: () => Promise<{ GET: (req: NextRequest) => Promise<Response>; POST?: (req: NextRequest) => Promise<Response> }>;
  /** Soma dado com dono por atendente: recusa a chave abaixo de gerente em "só os meus". */
  comDono: boolean;
  /** Papel mínimo da leitura (o mesmo da sessão). */
  papel: Role;
  /** Sub-caminhos que NÃO podem ficar públicos de carona. */
  subCaminhos: string[];
  /**
   * O POST virou ESCRITA por chave depois desta fase (02/12/2026, produtos): a prova dele mora em
   * `tests/unit/api-escrita-por-chave.test.ts`, e (d) não o cobra mais como fechado.
   */
  postAbertoAChave?: true;
  /** Textos que só existem na organização A. */
  deA: string[];
}

const UUID = "00000000-0000-4000-8000-000000000000";

const ROTAS: Rota[] = [
  {
    nome: "setores",
    caminho: "/api/v1/attendants/sectors",
    carregar: () => import("@/app/api/v1/attendants/sectors/route"),
    comDono: false,
    papel: "viewer",
    subCaminhos: [`/api/v1/attendants/sectors/${UUID}`],
    deA: ["Setor de A", "setor-a"],
  },
  {
    nome: "equipe atribuível",
    caminho: "/api/v1/team/assignable",
    carregar: () => import("@/app/api/v1/team/assignable/route"),
    comDono: false,
    papel: "agent",
    subCaminhos: ["/api/v1/team/assignable/x"],
    deA: [USER_A, "Pessoa de A"],
  },
  {
    nome: "produtos",
    caminho: "/api/v1/products",
    carregar: () => import("@/app/api/v1/products/route"),
    comDono: false,
    papel: "viewer",
    // `/products/<id>` virou porta de PATCH por chave (02/12/2026); o que segue fechado é o que vem depois.
    subCaminhos: [`/api/v1/products/${UUID}/fotos`, "/api/v1/products/import"],
    postAbertoAChave: true,
    deA: ["Produto de A", "produto-a"],
  },
  {
    nome: "etiquetas de contato",
    caminho: "/api/v1/contact-tags",
    carregar: () => import("@/app/api/v1/contact-tags/route"),
    comDono: true,
    papel: "viewer",
    subCaminhos: ["/api/v1/contact-tags/x"],
    deA: ["etiqueta-a", "conversa-a"],
  },
  {
    nome: "etiquetas de conversa",
    caminho: "/api/v1/conversation-tags",
    carregar: () => import("@/app/api/v1/conversation-tags/route"),
    comDono: true,
    papel: "viewer",
    subCaminhos: ["/api/v1/conversation-tags/x"],
    deA: ["conversa-a", "segredo-a"],
  },
];

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(checkRateLimit).mockImplementation(async () => ({ allowed: true }) as never);
  vi.mocked(limitesComCacheCurto).mockImplementation(async () => ({ limites: {}, leituraFalhou: false }) as never);
  vi.mocked(moduloLigado).mockImplementation(async () => true);
  // Sem Bearer a porta cai na sessão; aqui a sessão é "ninguém logado".
  vi.mocked(requireRole).mockResolvedValue({
    ok: false,
    response: new Response(JSON.stringify({ error: { code: "unauthenticated" } }), { status: 401 }),
  } as never);
});

/** A organização de cada consulta: `organization_id`, ou `id` na tabela de organizações. */
const orgDaConsulta = (c: { tabela: string; filtros: Record<string, unknown> }) =>
  c.tabela === "organizations" ? c.filtros.id : c.filtros.organization_id;

describe.each(ROTAS)("GET $caminho por token ($nome)", (rota) => {
  it("está em PUBLIC_PATHS (senão o proxy devolve 401 ao Bearer), e só o caminho exato", () => {
    expect(isPublicPath(rota.caminho)).toBe(true);
    for (const sub of rota.subCaminhos) expect(isPublicPath(sub), sub).toBe(false);
  });

  it("(a) token de B lê só B: nada de A no corpo, e toda consulta leva a organização do token", async () => {
    const db = bancoFalso();
    vi.mocked(createAdminClient).mockReturnValue(db as never);
    comoToken(ORG_B, "manager");
    const { GET } = await rota.carregar();

    const res = await GET(comBearer(`http://localhost${rota.caminho}`));
    expect(res.status).toBe(200);
    const corpo = await res.text();
    for (const texto of rota.deA) expect(corpo, `vazou ${texto}`).not.toContain(texto);
    expect(db.consultas.length).toBeGreaterThan(0);
    for (const c of db.consultas) expect(orgDaConsulta(c), `${c.tabela} sem a org do token`).toBe(ORG_B);
    for (const r of db.rpcs) expect(r.args.p_org).toBe(ORG_B);
  });

  it("(a) controle: o token de A lê o que é de A (o banco falso não está vazio)", async () => {
    const db = bancoFalso();
    vi.mocked(createAdminClient).mockReturnValue(db as never);
    comoToken(ORG_A, "manager");
    const { GET } = await rota.carregar();

    const res = await GET(comBearer(`http://localhost${rota.caminho}`));
    expect(res.status).toBe(200);
    const corpo = await res.text();
    expect(rota.deA.some((t) => corpo.includes(t)), corpo).toBe(true);
  });

  if (rota.comDono) {
    it("(b) 'só os meus': chave agent numa empresa em visibilidade own é recusada (403) antes de ler", async () => {
      const db = bancoFalso();
      vi.mocked(createAdminClient).mockReturnValue(db as never);
      comoToken(ORG_B, "agent");
      const { GET } = await rota.carregar();

      const res = await GET(comBearer(`http://localhost${rota.caminho}`));
      expect(res.status).toBe(403);
      // Só a leitura da configuração de visibilidade aconteceu; nenhum dado.
      expect(db.consultas.every((c) => c.tabela === "organizations")).toBe(true);
      expect(db.rpcs).toHaveLength(0);
    });
  } else {
    it("(b) não se aplica: sem dono por atendente, a chave do papel mínimo lê mesmo em 'só os meus'", async () => {
      const db = bancoFalso();
      vi.mocked(createAdminClient).mockReturnValue(db as never);
      comoToken(ORG_B, rota.papel);
      const { GET } = await rota.carregar();

      const res = await GET(comBearer(`http://localhost${rota.caminho}`));
      expect(res.status).toBe(200);
    });
  }

  it("papel abaixo do mínimo, ou sem o escopo de leitura, é recusado (403) sem consultar dado", async () => {
    const db = bancoFalso();
    vi.mocked(createAdminClient).mockReturnValue(db as never);
    const { GET } = await rota.carregar();

    if (rota.papel !== "viewer") {
      comoToken(ORG_B, "viewer");
      expect((await GET(comBearer(`http://localhost${rota.caminho}`))).status).toBe(403);
    }
    comoToken(ORG_B, "admin", ["mcp:write"]);
    expect((await GET(comBearer(`http://localhost${rota.caminho}`))).status).toBe(403);
    expect(db.consultas.filter((c) => c.tabela !== "organizations")).toHaveLength(0);
  });

  it("(c) sem token e sem cookie: 401", async () => {
    const db = bancoFalso();
    vi.mocked(createAdminClient).mockReturnValue(db as never);
    const { GET } = await rota.carregar();

    const res = await GET(semNada(`http://localhost${rota.caminho}`));
    expect(res.status).toBe(401);
    expect(validateBearerToken).not.toHaveBeenCalled();
  });

  it("(d) nenhuma escrita aberta: POST com Bearer e sem cookie leva 401 e não escreve", async () => {
    const db = bancoFalso();
    vi.mocked(createAdminClient).mockReturnValue(db as never);
    comoToken(ORG_B, "admin", ["mcp:read", "mcp:write"]);
    const modulo = await rota.carregar();
    const exportados = Object.keys(modulo);
    for (const metodo of ["PUT", "PATCH", "DELETE"]) expect(exportados, metodo).not.toContain(metodo);
    if (!modulo.POST || rota.postAbertoAChave) return;

    const res = await modulo.POST(
      comBearer(`http://localhost${rota.caminho}`, { method: "POST", body: JSON.stringify({ name: "x", nome: "x" }) }),
    );
    expect(res.status).toBe(401);
    expect(validateBearerToken).not.toHaveBeenCalled();
  });
});

/** Sessão de navegador logada com `papel` na organização A (o client da sessão é o banco falso). */
function comoSessao(papel: Role, db: ReturnType<typeof bancoFalso>) {
  vi.mocked(requireRole).mockResolvedValue({
    ok: true,
    user: { id: USER_A, idioma: "pt-BR" },
    org: { orgId: ORG_A, role: papel },
  } as never);
  vi.mocked(createClient).mockResolvedValue(db as never);
}

describe("GET /api/v1/products: custo só para gerente ou acima", () => {
  const consultaDoCatalogo = (db: ReturnType<typeof bancoFalso>) =>
    db.consultas.find((c) => c.tabela === "catalog_products");

  it.each(["viewer", "agent"] as Role[])("chave %s não recebe custo_cents (nem pede a coluna)", async (papel) => {
    const db = bancoFalso();
    vi.mocked(createAdminClient).mockReturnValue(db as never);
    comoToken(ORG_A, papel);
    const { GET } = await import("@/app/api/v1/products/route");

    const res = await GET(comBearer("http://localhost/api/v1/products"));
    expect(res.status).toBe(200);
    const corpo = await res.text();
    expect(corpo).toContain("Produto de A");
    expect(corpo).not.toContain("custo_cents");
    expect(corpo).not.toContain("4242");
    expect(consultaDoCatalogo(db)?.colunas).not.toContain("custo_cents");
  });

  it.each(["viewer", "agent"] as Role[])("sessão %s não recebe custo_cents", async (papel) => {
    const db = bancoFalso();
    comoSessao(papel, db);
    const { GET } = await import("@/app/api/v1/products/route");

    const res = await GET(semNada("http://localhost/api/v1/products"));
    expect(res.status).toBe(200);
    const corpo = await res.text();
    expect(corpo).toContain("Produto de A");
    expect(corpo).not.toContain("custo_cents");
  });

  it("controle: chave e sessão de gerente recebem o custo", async () => {
    const db = bancoFalso();
    vi.mocked(createAdminClient).mockReturnValue(db as never);
    comoToken(ORG_A, "manager");
    const { GET } = await import("@/app/api/v1/products/route");
    expect(await (await GET(comBearer("http://localhost/api/v1/products"))).text()).toContain('"custo_cents":4242');

    const db2 = bancoFalso();
    comoSessao("manager", db2);
    expect(await (await GET(semNada("http://localhost/api/v1/products"))).text()).toContain('"custo_cents":4242');
  });
});

describe("/api/v1/attendants/sectors: autoriza antes de perguntar pelo módulo", () => {
  it("GET anônimo: 401 sem consultar o módulo nem o banco", async () => {
    const db = bancoFalso();
    vi.mocked(createAdminClient).mockReturnValue(db as never);
    const { GET } = await import("@/app/api/v1/attendants/sectors/route");

    expect((await GET(semNada("http://localhost/api/v1/attendants/sectors"))).status).toBe(401);
    expect(moduloLigado).not.toHaveBeenCalled();
    expect(db.consultas).toHaveLength(0);
  });

  it("POST anônimo: 401 sem consultar o módulo", async () => {
    const { POST } = await import("@/app/api/v1/attendants/sectors/route");
    const res = await POST(
      new NextRequest("http://localhost/api/v1/attendants/sectors", { method: "POST", body: JSON.stringify({ name: "x" }) }),
    );
    expect(res.status).toBe(401);
    expect(moduloLigado).not.toHaveBeenCalled();
  });

  it("chave válida com o módulo desligado: 404, e não lê setores", async () => {
    const db = bancoFalso();
    vi.mocked(createAdminClient).mockReturnValue(db as never);
    vi.mocked(moduloLigado).mockImplementation(async () => false);
    comoToken(ORG_A, "manager");
    const { GET } = await import("@/app/api/v1/attendants/sectors/route");

    expect((await GET(comBearer("http://localhost/api/v1/attendants/sectors"))).status).toBe(404);
    expect(db.consultas.some((c) => c.tabela === "attendant_sectors")).toBe(false);
  });
});

describe("leitura por chave tem teto próprio de chamadas, separado do /api/mcp", () => {
  it.each(ROTAS)("$caminho: teto da chave estourado → 429 com Retry-After e X-RateLimit-*, sem ler dado", async (rota) => {
    const db = bancoFalso();
    vi.mocked(createAdminClient).mockReturnValue(db as never);
    comoToken(ORG_A, "manager");
    vi.mocked(checkRateLimit).mockImplementation(
      async (balde: string, limite: number) =>
        ({ allowed: !balde.startsWith("api:leitura:tok:"), count: limite + 1, limit: limite, window_sec: 60 }) as never,
    );
    const { GET } = await rota.carregar();

    const res = await GET(comBearer(`http://localhost${rota.caminho}`));
    expect(res.status).toBe(429);
    expect(res.headers.get("Retry-After")).toBe("60");
    expect(res.headers.get("X-RateLimit-Limit")).toBe("300");
    expect(res.headers.get("X-RateLimit-Remaining")).toBe("0");
    // A chamada recusada pelo teto da chave não gasta a cota da organização.
    const baldes = vi.mocked(checkRateLimit).mock.calls.map(([b]) => b);
    expect(baldes).toContain(`api:leitura:tok:${TOKEN_ID}`);
    expect(baldes.some((b) => b.startsWith("api:leitura:org:"))).toBe(false);
    expect(db.consultas.filter((c) => c.tabela !== "organizations")).toHaveLength(0);
    expect(db.rpcs).toHaveLength(0);
  });

  it("teto da organização estourado → 429", async () => {
    const db = bancoFalso();
    vi.mocked(createAdminClient).mockReturnValue(db as never);
    comoToken(ORG_A, "manager");
    vi.mocked(checkRateLimit).mockImplementation(
      async (balde: string, limite: number) =>
        ({ allowed: !balde.startsWith("api:leitura:org:"), count: limite + 1, limit: limite, window_sec: 60 }) as never,
    );
    const { GET } = await import("@/app/api/v1/products/route");

    const res = await GET(comBearer("http://localhost/api/v1/products"));
    expect(res.status).toBe(429);
    expect(res.headers.get("X-RateLimit-Limit")).toBe("1500");
  });

  it("o mcp_req_min do plano não aperta a leitura REST: segue 300 por chave e 1500 por empresa", async () => {
    const db = bancoFalso();
    vi.mocked(createAdminClient).mockReturnValue(db as never);
    vi.mocked(limitesComCacheCurto).mockImplementation(
      async () => ({ limites: { mcp_req_min: 30, acesso_api: 1 }, leituraFalhou: false }) as never,
    );
    comoToken(ORG_A, "manager");
    const { GET } = await import("@/app/api/v1/products/route");

    expect((await GET(comBearer("http://localhost/api/v1/products"))).status).toBe(200);
    const chamadas = vi.mocked(checkRateLimit).mock.calls.map(([b, l]) => [b, l]);
    expect(chamadas).toContainEqual([`api:leitura:tok:${TOKEN_ID}`, 300]);
    expect(chamadas).toContainEqual([`api:leitura:org:${ORG_A}`, 1500]);
    expect(chamadas.some(([balde]) => String(balde).startsWith("mcp:"))).toBe(false);
  });

  it("sessão por cookie não conta no teto", async () => {
    const db = bancoFalso();
    comoSessao("manager", db);
    const { GET } = await import("@/app/api/v1/products/route");

    expect((await GET(semNada("http://localhost/api/v1/products"))).status).toBe(200);
    expect(checkRateLimit).not.toHaveBeenCalled();
  });
});
