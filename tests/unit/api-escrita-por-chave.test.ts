/**
 * ESCRITA POR CHAVE `dsk_…` (decisão do dono do produto em 02/12/2026): etiquetas de conversa e de
 * contato, e produtos (criar e alterar). A agenda (marcar e remarcar) já aceitava chave e tem a prova
 * dela em `app/api/v1/agenda/agendamentos/route.test.ts`.
 *
 * A porta é a REAL (`autorizarAdministracao` → `resolveAuthDual`) e os handlers são os REAIS; só a
 * borda é falsa: o autenticador do token, a sessão, o contador do teto e o banco. O banco falso
 * registra cada operação com os seus `.eq()`, para conferir que TODA escrita leva a organização do
 * TOKEN (o client do token é service role: a RLS não protege).
 *
 * Por rota: (a) organização de outra chave não altera nada; (b) papel abaixo → 403; (c) sem
 * `mcp:write` → 403; (d) chave de agente de IA → 403; (e) "só os meus" onde há dono; (f) sem token e
 * sem cookie → 401; (g) teto de escrita → 429 com `Retry-After`; (h) audit com o token como ator;
 * (i) métodos não abertos seguem só de sessão; (j) a sessão por cookie continua igual.
 */
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { audit } from "@/lib/audit";
import { checkRateLimit } from "@/lib/ai/dispatcher/rate-limit";
import { requireRole } from "@/lib/auth/require-role";
import { isPublicPath } from "@/lib/auth/public-paths";
import { validateBearerToken } from "@/lib/mcp/auth";
import type { Role } from "@/lib/auth/types";

vi.mock("@/lib/billing/planos/limites-com-cache-curto", () => ({
  limitesComCacheCurto: vi.fn(async () => ({ limites: {}, leituraFalhou: false })),
}));
vi.mock("@/lib/auth/exigir-email-verificado", () => ({
  recusaSeEmailNaoVerificado: vi.fn(async () => null),
  contaPodeCriarArtefatos: vi.fn(async () => true),
}));
vi.mock("@/lib/auth/require-role", () => ({ requireRole: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({ createClient: vi.fn() }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: vi.fn() }));
vi.mock("@/lib/impersonate/support", () => ({ requireSupportWrite: vi.fn(async () => null) }));
vi.mock("@/lib/ai/dispatcher/rate-limit", () => ({
  checkRateLimit: vi.fn(async () => ({ allowed: true, window_start: 111 })),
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

import { createAdminClient } from "@/lib/supabase/admin";
import { createClient } from "@/lib/supabase/server";

const ORG_TOKEN = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const ORG_OUTRA = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const TOKEN_ID = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const DONO = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
const CONVERSA = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee";
const PRODUTO = "ffffffff-ffff-4fff-8fff-ffffffffffff";
const CONTATO = "12121212-1212-4121-8121-121212121212";

interface Chamada {
  tabela: string;
  op: "select" | "insert" | "update" | "delete";
  filtros: Record<string, unknown>;
  patch?: unknown;
}

/** Banco falso: registra cada operação com seus `.eq()` e responde pela tabela. */
function bancoFalso(linhas: Record<string, (c: Chamada) => unknown>) {
  const chamadas: Chamada[] = [];
  const rpcs: { nome: string; args: unknown }[] = [];
  const from = (tabela: string) => {
    const c: Chamada = { tabela, op: "select", filtros: {} };
    const resolver = () => {
      chamadas.push({ ...c, filtros: { ...c.filtros } });
      const dado = linhas[tabela]?.(c);
      return { data: dado ?? null, error: null, count: Array.isArray(dado) ? dado.length : dado ? 1 : 0 };
    };
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const chain: any = {
      select: () => chain,
      insert: (p: unknown) => ((c.op = "insert"), (c.patch = p), chain),
      update: (p: unknown) => ((c.op = "update"), (c.patch = p), chain),
      delete: () => ((c.op = "delete"), chain),
      eq: (col: string, v: unknown) => ((c.filtros[col] = v), chain),
      gt: () => chain,
      is: () => chain,
      in: () => chain,
      order: () => chain,
      limit: () => chain,
      maybeSingle: async () => resolver(),
      single: async () => resolver(),
      then: (ok: (v: unknown) => unknown, ko?: (e: unknown) => unknown) => Promise.resolve(resolver()).then(ok, ko),
    };
    return chain;
  };
  return {
    from,
    chamadas,
    rpcs,
    rpc: async (nome: string, args: unknown) => (rpcs.push({ nome, args }), { data: null, error: null }),
  };
}

/** Linhas que só existem na organização do TOKEN: consulta com outra org não acha nada. */
function bancoDaOrg(modoDeVisibilidade?: "own" | "all") {
  return bancoFalso({
    organizations: (c) =>
      c.filtros.id === ORG_TOKEN
        ? { settings: modoDeVisibilidade ? { visibility_mode: modoDeVisibilidade } : {}, currency: "BRL" }
        : null,
    conversations: (c) =>
      c.filtros.organization_id === ORG_TOKEN && c.filtros.id === CONVERSA
        ? {
            id: CONVERSA,
            organization_id: ORG_TOKEN,
            tags: ["vip"],
            assigned_to_user_id: DONO,
            service_revision: 3,
          }
        : null,
    // Só a guarda de contato pessoal acha a ficha; para a rota o contato não existe.
    contacts: (c) =>
      c.filtros.organization_id === ORG_TOKEN && c.filtros.id === CONTATO && c.filtros.is_personal === false
        ? { id: CONTATO }
        : null,
    catalog_products: (c) =>
      (c.op === "insert"
        ? (c.patch as { organization_id?: string }).organization_id === ORG_TOKEN
        : c.filtros.organization_id === ORG_TOKEN && c.filtros.id === PRODUTO)
        ? { id: PRODUTO, codigo: "P1", nome: "Produto", fotos: [] }
        : null,
  });
}

function comoToken(role: Role, scopes: string[], org = ORG_TOKEN) {
  vi.mocked(validateBearerToken).mockResolvedValue({
    organizationId: org,
    role,
    actor: { type: "api_token", id: TOKEN_ID, role },
    apiTokenId: TOKEN_ID,
    scopes: [...scopes, `role:${role}`],
    createdBy: DONO,
  } as never);
}

function comoAgenteDeIa() {
  vi.mocked(validateBearerToken).mockResolvedValue({
    organizationId: ORG_TOKEN,
    role: "admin",
    actor: { type: "ai_agent", id: "run-1", role: "admin", api_token_id: TOKEN_ID },
    apiTokenId: TOKEN_ID,
    scopes: ["mcp:read", "mcp:write", "actor:ai_agent", "role:admin"],
    createdBy: DONO,
  } as never);
}

function comoSessao(papel: Role, db: ReturnType<typeof bancoFalso>) {
  vi.mocked(requireRole).mockResolvedValue({
    ok: true,
    user: { id: DONO, idioma: "pt-BR" },
    org: { orgId: ORG_TOKEN, name: "Acme", role: papel },
  } as never);
  vi.mocked(createClient).mockResolvedValue(db as never);
}

function semSessao() {
  vi.mocked(requireRole).mockResolvedValue({
    ok: false,
    response: new Response(JSON.stringify({ error: { code: "unauthenticated" } }), { status: 401 }),
  } as never);
}

function req(url: string, method: string, body?: unknown, bearer = true, extra: Record<string, string> = {}) {
  return new NextRequest(`http://localhost${url}`, {
    method,
    headers: {
      "content-type": "application/json",
      ...(bearer ? { authorization: "Bearer dsk_teste_segredo" } : {}),
      ...extra,
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

const escritas = (db: ReturnType<typeof bancoFalso>) => db.chamadas.filter((c) => c.op !== "select");

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(checkRateLimit).mockResolvedValue({ allowed: true, window_start: 111 } as never);
});

// ─── Etiquetas de conversa ─────────────────────────────────────────────────────

describe("PATCH /api/v1/conversations/[id] por chave: só etiquetas", () => {
  const caminho = `/api/v1/conversations/${CONVERSA}`;
  const ctx = { params: Promise.resolve({ id: CONVERSA }) };
  const carregar = () => import("@/app/api/v1/conversations/[id]/route");

  it("chave agent + mcp:write troca as etiquetas, só na organização do token, e o audit leva o token", async () => {
    const db = bancoDaOrg();
    vi.mocked(createAdminClient).mockReturnValue(db as never);
    comoToken("agent", ["mcp:write"]);
    const { PATCH } = await carregar();
    const res = await PATCH(req(caminho, "PATCH", { tags: ["Lead Quente"], organization_id: ORG_OUTRA }), ctx);
    expect(res.status).toBe(200);
    const [escrita] = escritas(db);
    expect(escrita).toMatchObject({ tabela: "conversations", op: "update", filtros: { organization_id: ORG_TOKEN, id: CONVERSA } });
    expect(escrita?.patch).toEqual({ tags: ["lead quente"] });
    expect(db.chamadas.every((c) => c.tabela === "organizations" || c.filtros.organization_id === ORG_TOKEN)).toBe(true);
    expect(audit).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "conversation.tags_changed",
        organizationId: ORG_TOKEN,
        actorUserId: null,
        actorApiTokenId: TOKEN_ID,
      }),
    );
  });

  it("(a) conversa de OUTRA organização: 404, e a escrita leva a org do token (não alcança a outra)", async () => {
    const db = bancoDaOrg();
    vi.mocked(createAdminClient).mockReturnValue(db as never);
    comoToken("agent", ["mcp:write"]);
    const outra = "34343434-3434-4343-8343-343434343434";
    const { PATCH } = await carregar();
    const res = await PATCH(req(`/api/v1/conversations/${outra}`, "PATCH", { tags: ["x"] }), {
      params: Promise.resolve({ id: outra }),
    });
    expect(res.status).toBe(404);
    expect(escritas(db).every((c) => c.filtros.organization_id === ORG_TOKEN)).toBe(true);
    expect(audit).not.toHaveBeenCalled();
  });

  it("por chave, `status` (assumir/encerrar/arquivar) é recusado com 403 e nada é gravado", async () => {
    const db = bancoDaOrg();
    vi.mocked(createAdminClient).mockReturnValue(db as never);
    comoToken("admin", ["mcp:write"]);
    const { PATCH } = await carregar();
    for (const corpo of [{ status: "closed" }, { status: "archived", tags: ["x"] }]) {
      const res = await PATCH(req(caminho, "PATCH", corpo), ctx);
      expect(res.status).toBe(403);
    }
    expect(escritas(db)).toEqual([]);
    expect(db.rpcs).toEqual([]);
  });

  it("(b)(c)(d) viewer, sem mcp:write e chave de agente de IA → 403, sem escrita", async () => {
    const db = bancoDaOrg();
    vi.mocked(createAdminClient).mockReturnValue(db as never);
    const { PATCH } = await carregar();
    comoToken("viewer", ["mcp:write"]);
    expect((await PATCH(req(caminho, "PATCH", { tags: ["x"] }), ctx)).status).toBe(403);
    comoToken("admin", ["mcp:read"]);
    expect((await PATCH(req(caminho, "PATCH", { tags: ["x"] }), ctx)).status).toBe(403);
    comoAgenteDeIa();
    expect((await PATCH(req(caminho, "PATCH", { tags: ["x"] }), ctx)).status).toBe(403);
    expect(escritas(db)).toEqual([]);
  });

  it("(e) empresa em \"só os meus\": chave agent → 403; chave manager passa", async () => {
    const db = bancoDaOrg("own");
    vi.mocked(createAdminClient).mockReturnValue(db as never);
    const { PATCH } = await carregar();
    comoToken("agent", ["mcp:write"]);
    expect((await PATCH(req(caminho, "PATCH", { tags: ["x"] }), ctx)).status).toBe(403);
    expect(escritas(db)).toEqual([]);
    comoToken("manager", ["mcp:write"]);
    expect((await PATCH(req(caminho, "PATCH", { tags: ["x"] }), ctx)).status).toBe(200);
  });

  it("(g) teto de escrita da chave → 429 com Retry-After, sem escrita", async () => {
    const db = bancoDaOrg();
    vi.mocked(createAdminClient).mockReturnValue(db as never);
    comoToken("agent", ["mcp:write"]);
    vi.mocked(checkRateLimit).mockResolvedValueOnce({ allowed: false, window_start: 111 } as never);
    const { PATCH } = await carregar();
    const res = await PATCH(req(caminho, "PATCH", { tags: ["x"] }), ctx);
    expect(res.status).toBe(429);
    expect(res.headers.get("Retry-After")).toBeTruthy();
    expect(escritas(db)).toEqual([]);
  });

  it("(f)(i) sem token e sem cookie → 401; o GET do mesmo caminho segue só-sessão (Bearer → 401)", async () => {
    semSessao();
    const { PATCH, GET } = await carregar();
    expect((await PATCH(req(caminho, "PATCH", { tags: ["x"] }, false), ctx)).status).toBe(401);
    comoToken("admin", ["mcp:read", "mcp:write"]);
    vi.mocked(createClient).mockResolvedValue(bancoDaOrg() as never);
    expect((await GET(req(caminho, "GET"), ctx)).status).toBe(401);
    expect(validateBearerToken).not.toHaveBeenCalled();
  });

  it("(j) a sessão continua igual: piso agent pela requireRole, `status` permitido, audit da pessoa", async () => {
    const db = bancoDaOrg();
    comoSessao("agent", db);
    vi.mocked(createAdminClient).mockReturnValue(db as never);
    const { PATCH } = await carregar();
    const res = await PATCH(req(caminho, "PATCH", { tags: ["x"] }, false), ctx);
    expect(res.status).toBe(200);
    expect(vi.mocked(requireRole).mock.calls[0]?.[0]).toBe("agent");
    expect(validateBearerToken).not.toHaveBeenCalled();
    expect(audit).toHaveBeenCalledWith(
      expect.objectContaining({ action: "conversation.tags_changed", actorUserId: DONO, actorApiTokenId: null }),
    );
    // `status` pela tela não é afetado pela recusa da chave.
    expect((await PATCH(req(caminho, "PATCH", { status: "closed" }, false), ctx)).status).not.toBe(403);
  });
});

// ─── Etiquetas de contato ──────────────────────────────────────────────────────

describe("PATCH /api/v1/contacts/[id] por chave: etiquetas seguem o \"só os meus\"", () => {
  const caminho = `/api/v1/contacts/${CONTATO}`;
  const ctx = { params: Promise.resolve({ id: CONTATO }) };

  it("(e) empresa em \"só os meus\": chave agent mandando `tags` → 403 antes de qualquer escrita", async () => {
    const db = bancoDaOrg("own");
    vi.mocked(createAdminClient).mockReturnValue(db as never);
    comoToken("agent", ["mcp:write"]);
    const { PATCH } = await import("@/app/api/v1/contacts/[id]/route");
    const res = await PATCH(req(caminho, "PATCH", { tags: ["vip"] }), ctx);
    expect(res.status).toBe(403);
    expect(escritas(db)).toEqual([]);
    expect(db.chamadas.some((c) => c.tabela === "contacts" && c.filtros.is_personal !== false)).toBe(false);
  });

  it("a mesma chave, sem `tags` no corpo, não passa pela recusa das etiquetas (o resto do PATCH segue como era)", async () => {
    const db = bancoDaOrg("own");
    vi.mocked(createAdminClient).mockReturnValue(db as never);
    comoToken("agent", ["mcp:write"]);
    const { PATCH } = await import("@/app/api/v1/contacts/[id]/route");
    const res = await PATCH(req(caminho, "PATCH", { name: "Fulano" }), ctx);
    expect(res.status).not.toBe(403);
    // O handler chegou a consultar o contato — e com a organização do token.
    const doContato = db.chamadas.filter((c) => c.tabela === "contacts" && c.filtros.is_personal !== false);
    expect(doContato.length).toBeGreaterThan(0);
    expect(doContato.every((c) => c.filtros.organization_id === ORG_TOKEN)).toBe(true);
  });

  it("chave manager etiqueta mesmo em \"só os meus\" (passa da recusa)", async () => {
    const db = bancoDaOrg("own");
    vi.mocked(createAdminClient).mockReturnValue(db as never);
    comoToken("manager", ["mcp:write"]);
    const { PATCH } = await import("@/app/api/v1/contacts/[id]/route");
    const res = await PATCH(req(caminho, "PATCH", { tags: ["vip"] }), ctx);
    expect(res.status).not.toBe(403);
    expect(
      db.chamadas.some(
        (c) => c.tabela === "contacts" && c.filtros.is_personal !== false && c.filtros.organization_id === ORG_TOKEN,
      ),
    ).toBe(true);
  });
});

// ─── Produtos ──────────────────────────────────────────────────────────────────

describe("POST /api/v1/products por chave (gerente)", () => {
  const corpo = { codigo: "P1", nome: "Produto", preco_cents: 1000, custo_cents: 400 };

  it("chave manager + mcp:write cria na organização do TOKEN (org do corpo ignorada) e o audit leva o token", async () => {
    const db = bancoDaOrg();
    vi.mocked(createAdminClient).mockReturnValue(db as never);
    comoToken("manager", ["mcp:write"]);
    const { POST } = await import("@/app/api/v1/products/route");
    const res = await POST(req("/api/v1/products", "POST", { ...corpo, organization_id: ORG_OUTRA }));
    expect(res.status).toBe(201);
    const [insert] = escritas(db);
    expect(insert).toMatchObject({ tabela: "catalog_products", op: "insert" });
    expect(insert?.patch).toMatchObject({ organization_id: ORG_TOKEN, moeda: "BRL", custo_cents: 400 });
    expect(audit).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "catalog_product.created",
        organizationId: ORG_TOKEN,
        actorUserId: null,
        actorApiTokenId: TOKEN_ID,
      }),
    );
  });

  it("(b)(c)(d) chave agent, sem mcp:write e de agente de IA → 403, sem escrita", async () => {
    const db = bancoDaOrg();
    vi.mocked(createAdminClient).mockReturnValue(db as never);
    const { POST } = await import("@/app/api/v1/products/route");
    comoToken("agent", ["mcp:write"]);
    expect((await POST(req("/api/v1/products", "POST", corpo))).status).toBe(403);
    comoToken("admin", ["mcp:read"]);
    expect((await POST(req("/api/v1/products", "POST", corpo))).status).toBe(403);
    comoAgenteDeIa();
    expect((await POST(req("/api/v1/products", "POST", corpo))).status).toBe(403);
    expect(escritas(db)).toEqual([]);
  });

  it("por chave, `fotos` é recusado (403): foto segue só pela tela", async () => {
    const db = bancoDaOrg();
    vi.mocked(createAdminClient).mockReturnValue(db as never);
    comoToken("admin", ["mcp:write"]);
    const { POST } = await import("@/app/api/v1/products/route");
    const res = await POST(req("/api/v1/products", "POST", { ...corpo, fotos: ["https://exemplo.com/a.jpg"] }));
    expect(res.status).toBe(403);
    expect(escritas(db)).toEqual([]);
  });

  it("Idempotency-Key: precisa ser UUID (400); com UUID, reserva a chave na organização do token", async () => {
    const db = bancoDaOrg();
    vi.mocked(createAdminClient).mockReturnValue(db as never);
    comoToken("manager", ["mcp:write"]);
    const { POST } = await import("@/app/api/v1/products/route");
    expect(
      (await POST(req("/api/v1/products", "POST", corpo, true, { "Idempotency-Key": "nao-e-uuid" }))).status,
    ).toBe(400);
    expect(escritas(db)).toEqual([]);

    const chave = "56565656-5656-4565-8565-565656565656";
    const res = await POST(req("/api/v1/products", "POST", corpo, true, { "Idempotency-Key": chave }));
    expect(res.status).toBe(201);
    const reserva = escritas(db).find((c) => c.tabela === "idempotency_keys" && c.op === "insert");
    expect(reserva?.patch).toMatchObject({ organization_id: ORG_TOKEN, key: chave, endpoint: "POST /api/v1/products" });
  });

  it("(g) teto de escrita → 429 com Retry-After, sem escrita", async () => {
    const db = bancoDaOrg();
    vi.mocked(createAdminClient).mockReturnValue(db as never);
    comoToken("manager", ["mcp:write"]);
    vi.mocked(checkRateLimit).mockResolvedValueOnce({ allowed: false, window_start: 111 } as never);
    const { POST } = await import("@/app/api/v1/products/route");
    const res = await POST(req("/api/v1/products", "POST", corpo));
    expect(res.status).toBe(429);
    expect(res.headers.get("Retry-After")).toBeTruthy();
    expect(escritas(db)).toEqual([]);
  });

  it("(f)(j) sem token e sem cookie → 401; a sessão manager continua criando pelo mesmo piso", async () => {
    semSessao();
    const { POST } = await import("@/app/api/v1/products/route");
    expect((await POST(req("/api/v1/products", "POST", corpo, false))).status).toBe(401);

    const db = bancoDaOrg();
    comoSessao("manager", db);
    vi.mocked(createAdminClient).mockReturnValue(db as never);
    const res = await POST(req("/api/v1/products", "POST", corpo, false));
    expect(res.status).toBe(201);
    expect(vi.mocked(requireRole).mock.calls.at(-1)?.[0]).toBe("manager");
    expect(validateBearerToken).not.toHaveBeenCalled();
    expect(audit).toHaveBeenCalledWith(
      expect.objectContaining({ action: "catalog_product.created", actorUserId: DONO, actorApiTokenId: null }),
    );
  });
});

describe("PATCH /api/v1/products/[id] por chave (gerente); DELETE segue só de sessão", () => {
  const caminho = `/api/v1/products/${PRODUTO}`;
  const ctx = { params: Promise.resolve({ id: PRODUTO }) };

  it("chave manager altera na organização do TOKEN e o audit leva o token", async () => {
    const db = bancoDaOrg();
    vi.mocked(createAdminClient).mockReturnValue(db as never);
    comoToken("manager", ["mcp:write"]);
    const { PATCH } = await import("@/app/api/v1/products/[id]/route");
    const res = await PATCH(req(caminho, "PATCH", { preco_cents: 2000 }), ctx);
    expect(res.status).toBe(200);
    const [update] = escritas(db);
    expect(update).toMatchObject({ tabela: "catalog_products", op: "update", filtros: { organization_id: ORG_TOKEN, id: PRODUTO } });
    expect(audit).toHaveBeenCalledWith(
      expect.objectContaining({ action: "catalog_product.updated", actorUserId: null, actorApiTokenId: TOKEN_ID }),
    );
  });

  it("(a) produto de outra organização → 404, e o update levou a org do token", async () => {
    const db = bancoDaOrg();
    vi.mocked(createAdminClient).mockReturnValue(db as never);
    comoToken("manager", ["mcp:write"]);
    const outro = "78787878-7878-4787-8787-787878787878";
    const { PATCH } = await import("@/app/api/v1/products/[id]/route");
    const res = await PATCH(req(`/api/v1/products/${outro}`, "PATCH", { preco_cents: 1 }), {
      params: Promise.resolve({ id: outro }),
    });
    expect(res.status).toBe(404);
    expect(escritas(db).every((c) => c.filtros.organization_id === ORG_TOKEN)).toBe(true);
    expect(audit).not.toHaveBeenCalled();
  });

  it("(b)(c)(d) agent, sem mcp:write, agente de IA → 403; `fotos` por chave → 403", async () => {
    const db = bancoDaOrg();
    vi.mocked(createAdminClient).mockReturnValue(db as never);
    const { PATCH } = await import("@/app/api/v1/products/[id]/route");
    comoToken("agent", ["mcp:write"]);
    expect((await PATCH(req(caminho, "PATCH", { preco_cents: 1 }), ctx)).status).toBe(403);
    comoToken("admin", ["mcp:read"]);
    expect((await PATCH(req(caminho, "PATCH", { preco_cents: 1 }), ctx)).status).toBe(403);
    comoAgenteDeIa();
    expect((await PATCH(req(caminho, "PATCH", { preco_cents: 1 }), ctx)).status).toBe(403);
    comoToken("admin", ["mcp:write"]);
    expect((await PATCH(req(caminho, "PATCH", { fotos: [] }), ctx)).status).toBe(403);
    expect(escritas(db)).toEqual([]);
  });

  it("(i) DELETE por chave sem cookie → 401 (só de sessão), sem consultar o token", async () => {
    semSessao();
    comoToken("admin", ["mcp:write"]);
    const { DELETE } = await import("@/app/api/v1/products/[id]/route");
    expect((await DELETE(req(caminho, "DELETE"), ctx)).status).toBe(401);
    expect(validateBearerToken).not.toHaveBeenCalled();
  });

  it("(j) a sessão manager continua alterando pelo mesmo piso", async () => {
    const db = bancoDaOrg();
    comoSessao("manager", db);
    vi.mocked(createAdminClient).mockReturnValue(db as never);
    const { PATCH } = await import("@/app/api/v1/products/[id]/route");
    expect((await PATCH(req(caminho, "PATCH", { preco_cents: 3 }, false), ctx)).status).toBe(200);
    expect(vi.mocked(requireRole).mock.calls.at(-1)?.[0]).toBe("manager");
    expect(validateBearerToken).not.toHaveBeenCalled();
  });
});

describe("public-paths: só o caminho exato das escritas abertas", () => {
  const U = "11111111-1111-4111-8111-111111111111";
  it("libera o PATCH de conversa e de produto por id (UUID, `$`)", () => {
    for (const p of [`/api/v1/conversations/${U}`, `/api/v1/products/${U}`, "/api/v1/products"]) {
      expect(isPublicPath(p), p).toBe(true);
    }
  });
  it("não dá carona a irmãos e sub-caminhos", () => {
    for (const p of [
      "/api/v1/conversations/counts",
      "/api/v1/conversations/bulk",
      `/api/v1/conversations/${U}/close`,
      `/api/v1/conversations/${U}/claim`,
      `/api/v1/conversations/${U}/messages`,
      "/api/v1/conversations/nao-uuid",
      `/api/v1/products/${U}/fotos`,
      "/api/v1/products/import",
      "/api/v1/products/nao-uuid",
      "/api/v1/agenda/agendamentos/" + U,
    ]) {
      expect(isPublicPath(p), p).toBe(false);
    }
  });
});
