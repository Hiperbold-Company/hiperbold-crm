/**
 * API fase 1 (17/10/2026): operações de ADMINISTRAÇÃO da organização por token
 * `Authorization: Bearer dsk_…`.
 *
 * O que se prova, pelo comportamento das rotas (nada de mock do código sob teste —
 * só a borda: banco falso, autenticador de token, sessão):
 *  - token com papel/escopo suficiente passa; abaixo do piso da sessão ou sem
 *    `mcp:write` leva 403;
 *  - a organização vem da LINHA DO TOKEN: id de outra organização responde 404, e
 *    toda consulta/escrita leva o filtro `organization_id` do token (o client do
 *    token é o admin, sem RLS);
 *  - o audit carrega `actor_api_token_id`;
 *  - o caminho de cookie continua pedindo o MESMO papel de antes;
 *  - `public-paths` só libera o caminho exato (UUID, `$`).
 */
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { audit } from "@/lib/audit";
import { checkRateLimit, devolverRateLimit } from "@/lib/ai/dispatcher/rate-limit";
import { emitirConvite, reenviarConvite } from "@/lib/team/convites";
import { requireRole } from "@/lib/auth/require-role";
import { isPublicPath } from "@/lib/auth/public-paths";
import { McpAuthError, validateBearerToken } from "@/lib/mcp/auth";
import type { Role } from "@/lib/auth/types";

// D-227: dublê da leitura do plano — o plano inclui API e MCP (o tema deste
// teste é outro; as travas do plano têm teste próprio).
vi.mock("@/lib/billing/planos/limites-com-cache-curto", () => ({
  limitesComCacheCurto: vi.fn(async () => ({ limites: {}, leituraFalhou: false })),
}));
// D-204: a trava "Confirme seu e-mail" tem teste próprio (tests/unit/trava-de-email-nao-verificado.test.ts); aqui a
// conta é tratada como verificada para este arquivo continuar medindo o que é dele.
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
vi.mock("@/lib/team/convites", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/lib/team/convites")>();
  return {
    ...real,
    reenviarConvite: vi.fn(real.reenviarConvite),
    emitirConvite: vi.fn(async (_admin: unknown, p: { email: string }) => ({
      convite: { id: "inv-1", expires_at: "2099-01-01T00:00:00Z", email: p.email },
      accept_url: "https://app.example/team/accept-invite/SEGREDO",
      email_dispatched: true,
      renovado: false,
    })),
  };
});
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
const ALVO = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee";
const FUNIL = "ffffffff-ffff-4fff-8fff-ffffffffffff";

interface Chamada {
  tabela: string;
  op: "select" | "insert" | "update" | "delete";
  filtros: Record<string, unknown>;
  patch?: unknown;
}

/** Banco falso: registra cada operação com seus `.eq()` e responde pela tabela. */
function bancoFalso(linhas: Record<string, (c: Chamada) => unknown>) {
  const chamadas: Chamada[] = [];
  const from = (tabela: string) => {
    const c: Chamada = { tabela, op: "select", filtros: {} };
    const resolver = () => {
      chamadas.push({ ...c });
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
      is: () => chain,
      in: () => chain,
      order: () => chain,
      limit: () => chain,
      maybeSingle: async () => resolver(),
      single: async () => resolver(),
      then: (ok: (v: unknown) => unknown, ko?: (e: unknown) => unknown) =>
        Promise.resolve(resolver()).then(ok, ko),
    };
    return chain;
  };
  return { from, chamadas, rpc: async () => ({ data: null, error: null }) };
}

function comoToken(role: Role, scopes: string[]) {
  vi.mocked(validateBearerToken).mockResolvedValue({
    organizationId: ORG_TOKEN,
    role,
    actor: { type: "api_token", id: TOKEN_ID, role },
    apiTokenId: TOKEN_ID,
    scopes: [...scopes, `role:${role}`],
    createdBy: DONO,
  });
}

function req(url: string, method: string, body?: unknown, bearer = true) {
  return new NextRequest(`http://localhost${url}`, {
    method,
    headers: {
      "content-type": "application/json",
      ...(bearer ? { authorization: "Bearer dsk_teste_segredo" } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("papel e escopo do token (mesmo piso da sessão)", () => {
  it("GET /team: manager + mcp:read lê; agent leva 403; sem mcp:read leva 403", async () => {
    const db = bancoFalso({ user_organizations: () => [] });
    vi.mocked(createAdminClient).mockReturnValue(db as never);
    const { GET } = await import("@/app/api/v1/team/route");

    comoToken("manager", ["mcp:read"]);
    expect((await GET(req("/api/v1/team", "GET"))).status).toBe(200);
    // A organização do consulta é a do TOKEN.
    expect(db.chamadas[0]?.filtros.organization_id).toBe(ORG_TOKEN);

    comoToken("agent", ["mcp:read"]);
    expect((await GET(req("/api/v1/team", "GET"))).status).toBe(403);

    comoToken("manager", ["mcp:write"]);
    expect((await GET(req("/api/v1/team", "GET"))).status).toBe(403);
  });

  it("POST /team/invite: manager NÃO convida (piso é admin); admin sem mcp:write NÃO convida", async () => {
    const { POST } = await import("@/app/api/v1/team/invite/route");
    const corpo = { invitations: [{ email: "novo@x.com", role: "agent" }] };

    comoToken("manager", ["mcp:write"]);
    expect((await POST(req("/api/v1/team/invite", "POST", corpo))).status).toBe(403);

    comoToken("admin", ["mcp:read"]);
    expect((await POST(req("/api/v1/team/invite", "POST", corpo))).status).toBe(403);
  });

  it("token inválido/revogado fecha em 401 antes de qualquer leitura", async () => {
    vi.mocked(validateBearerToken).mockRejectedValue(new McpAuthError(-32001, 401, "Token revoked."));
    const { GET } = await import("@/app/api/v1/team/route");
    expect((await GET(req("/api/v1/team", "GET"))).status).toBe(401);
  });

  it("PATCH config do funil: admin é o piso (manager leva 403)", async () => {
    const { PATCH } = await import("@/app/api/v1/pipelines/[id]/config/route");
    comoToken("manager", ["mcp:write"]);
    const res = await PATCH(req(`/api/v1/pipelines/${FUNIL}/config`, "PATCH", { won_reason_required: true }), {
      params: Promise.resolve({ id: FUNIL }),
    });
    expect(res.status).toBe(403);
  });

  it("PATCH /settings/organizacao: admin é o piso (manager leva 403)", async () => {
    const { PATCH } = await import("@/app/api/v1/settings/organizacao/route");
    comoToken("manager", ["mcp:write"]);
    expect((await PATCH(req("/api/v1/settings/organizacao", "PATCH", { display_name: "X" }))).status).toBe(403);
  });
});

describe("a organização é a do token (isolamento)", () => {
  it("PATCH /team/[user]/role: membro de OUTRA organização → 404 e nenhuma escrita", async () => {
    // Só devolve o membro se o filtro for a organização dele (ORG_OUTRA).
    const db = bancoFalso({
      user_organizations: (c) =>
        c.op === "select" && c.filtros.organization_id === ORG_OUTRA
          ? { id: "m1", user_id: ALVO, role: "agent", revoked_at: null }
          : null,
    });
    vi.mocked(createAdminClient).mockReturnValue(db as never);
    comoToken("admin", ["mcp:write"]);
    const { PATCH } = await import("@/app/api/v1/team/[user_id]/role/route");
    // `organization_id` no corpo NÃO é lido.
    const res = await PATCH(req(`/api/v1/team/${ALVO}/role`, "PATCH", { role: "manager", organization_id: ORG_OUTRA }), {
      params: Promise.resolve({ user_id: ALVO }),
    });
    expect(res.status).toBe(404);
    expect(db.chamadas.every((c) => c.filtros.organization_id === ORG_TOKEN)).toBe(true);
    expect(db.chamadas.some((c) => c.op === "update")).toBe(false);
  });

  it("PATCH /team/[user]/role: admin do token muda o papel e o audit leva o token", async () => {
    const db = bancoFalso({
      user_organizations: (c) =>
        c.op === "select" && c.filtros.organization_id === ORG_TOKEN
          ? { id: "m1", user_id: ALVO, role: "agent", revoked_at: null }
          : null,
    });
    vi.mocked(createAdminClient).mockReturnValue(db as never);
    comoToken("admin", ["mcp:write"]);
    const { PATCH } = await import("@/app/api/v1/team/[user_id]/role/route");
    const res = await PATCH(req(`/api/v1/team/${ALVO}/role`, "PATCH", { role: "manager" }), {
      params: Promise.resolve({ user_id: ALVO }),
    });
    expect(res.status).toBe(200);
    const escrita = db.chamadas.find((c) => c.op === "update");
    expect(escrita?.filtros.organization_id).toBe(ORG_TOKEN);
    expect(escrita?.patch).toMatchObject({ role: "manager" });
    expect(audit).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "team.role_changed",
        organizationId: ORG_TOKEN,
        actorApiTokenId: TOKEN_ID,
        actorUserId: null,
      }),
    );
  });

  it("revogar o acesso do próprio DONO da chave é recusado (a chave morreria junto)", async () => {
    const db = bancoFalso({ user_organizations: () => null });
    vi.mocked(createAdminClient).mockReturnValue(db as never);
    comoToken("admin", ["mcp:write"]);
    const { POST } = await import("@/app/api/v1/team/[user_id]/revoke/route");
    const res = await POST(req(`/api/v1/team/${DONO}/revoke`, "POST"), {
      params: Promise.resolve({ user_id: DONO }),
    });
    expect(res.status).toBe(409);
    expect(db.chamadas).toEqual([]);
  });

  it("PATCH config do funil de outra organização → 404, sem escrita; do próprio → grava e audita o token", async () => {
    const db = bancoFalso({
      crm_pipelines: (c) =>
        c.filtros.organization_id !== ORG_TOKEN
          ? null
          : c.op === "update"
            ? [{ id: FUNIL }] // PostgREST devolve as linhas gravadas (a trava otimista confere que houve uma)
            : { id: FUNIL, name: "Vendas", vocabulary: {}, settings: { fields: [] } },
    });
    vi.mocked(createAdminClient).mockReturnValue(db as never);
    const { PATCH } = await import("@/app/api/v1/pipelines/[id]/config/route");
    const OUTRO = "99999999-9999-4999-8999-999999999999";

    comoToken("admin", ["mcp:write"]);
    // Funil que não é da org do token: o lookup filtrado por organização não acha.
    const bancoVazio = bancoFalso({ crm_pipelines: () => null });
    vi.mocked(createAdminClient).mockReturnValue(bancoVazio as never);
    const alheio = await PATCH(req(`/api/v1/pipelines/${OUTRO}/config`, "PATCH", { won_reason_required: true }), {
      params: Promise.resolve({ id: OUTRO }),
    });
    expect(alheio.status).toBe(404);
    expect(bancoVazio.chamadas.some((c) => c.op === "update")).toBe(false);

    vi.mocked(createAdminClient).mockReturnValue(db as never);
    const meu = await PATCH(req(`/api/v1/pipelines/${FUNIL}/config`, "PATCH", { won_reason_required: true }), {
      params: Promise.resolve({ id: FUNIL }),
    });
    expect(meu.status).toBe(200);
    const escrita = db.chamadas.find((c) => c.op === "update");
    expect(escrita?.filtros).toMatchObject({ id: FUNIL, organization_id: ORG_TOKEN });
    expect(audit).toHaveBeenCalledWith(
      expect.objectContaining({ action: "pipeline.config_updated", actorApiTokenId: TOKEN_ID }),
    );
  });

  it("etapa: cor inválida é recusada (422); cor válida chega ao banco com o filtro da organização do token", async () => {
    const etapa = { id: "s1", name: "Novo", slug: "novo", position: 1000, is_won: false, is_lost: false, is_archived: false };
    const db = bancoFalso({
      crm_pipelines: (c) => (c.filtros.organization_id === ORG_TOKEN ? { id: FUNIL } : null),
      crm_stages: (c) => (c.op === "select" ? [etapa] : null),
    });
    vi.mocked(createAdminClient).mockReturnValue(db as never);
    comoToken("manager", ["mcp:write"]);
    const { PATCH } = await import("@/app/api/v1/pipelines/[id]/stages/[stageId]/route");
    const ctx = { params: Promise.resolve({ id: FUNIL, stageId: "s1" }) };

    const ruim = await PATCH(req(`/api/v1/pipelines/${FUNIL}/stages/s1`, "PATCH", { color: "azul" }), ctx);
    expect(ruim.status).toBe(422);
    expect(db.chamadas.some((c) => c.op === "update")).toBe(false);

    const boa = await PATCH(req(`/api/v1/pipelines/${FUNIL}/stages/s1`, "PATCH", { color: "#3B82F6" }), ctx);
    expect(boa.status).toBe(200);
    const escrita = db.chamadas.find((c) => c.tabela === "crm_stages" && c.op === "update");
    expect(escrita?.patch).toMatchObject({ color: "#3B82F6" });
    expect(escrita?.filtros).toMatchObject({ id: "s1", organization_id: ORG_TOKEN });
    expect(audit).toHaveBeenCalledWith(
      expect.objectContaining({ action: "pipeline.stage_updated", actorApiTokenId: TOKEN_ID }),
    );
  });

  it("PATCH /settings/organizacao: token admin grava a organização DELE e o audit leva o token", async () => {
    const atual = {
      display_name: "Acme",
      legal_name: "Acme Ltda",
      cnpj: null,
      country: null,
      timezone: "America/Sao_Paulo",
      locale: "pt-BR",
      currency: "BRL",
      media_retention_days: 365,
      dpo_email: null,
      privacy_policy_url: null,
      onboarding_state: null,
      interface_settings: null,
    };
    const db = bancoFalso({ organizations: (c) => (c.op === "select" ? atual : null) });
    vi.mocked(createAdminClient).mockReturnValue(db as never);
    comoToken("admin", ["mcp:write"]);
    const { PATCH } = await import("@/app/api/v1/settings/organizacao/route");
    const res = await PATCH(req("/api/v1/settings/organizacao", "PATCH", { display_name: "Acme 2" }));
    expect(res.status).toBe(200);
    const escrita = db.chamadas.find((c) => c.op === "update");
    expect(escrita?.filtros.id).toBe(ORG_TOKEN);
    // Só a chave pedida é gravada: o PATCH parcial não reescreve as outras nove colunas.
    expect(escrita?.patch).toEqual({ display_name: "Acme 2" });
    expect(audit).toHaveBeenCalledWith(
      expect.objectContaining({ action: "org.updated", organizationId: ORG_TOKEN, actorApiTokenId: TOKEN_ID }),
    );
  });
});

describe("endurecimentos da auditoria", () => {
  const ctxContato = { params: Promise.resolve({ id: ALVO }) };

  it("DELETE /contacts/[id]: token agent leva 403 (piso do token é gerente); manager passa do portão", async () => {
    const db = bancoFalso({ contacts: () => null });
    vi.mocked(createAdminClient).mockReturnValue(db as never);
    const { DELETE } = await import("@/app/api/v1/contacts/[id]/route");

    comoToken("agent", ["mcp:write"]);
    expect((await DELETE(req(`/api/v1/contacts/${ALVO}`, "DELETE"), ctxContato)).status).toBe(403);
    expect(db.chamadas.some((c) => c.op === "delete")).toBe(false);

    comoToken("manager", ["mcp:write"]);
    const res = await DELETE(req(`/api/v1/contacts/${ALVO}`, "DELETE"), ctxContato);
    expect(res.status).not.toBe(403);
  });

  it("DELETE /contacts/[id]: a sessão agent continua podendo (só o token ganhou piso)", async () => {
    vi.mocked(requireRole).mockResolvedValue({
      ok: true,
      user: { id: DONO, idioma: "pt-BR" },
      org: { orgId: ORG_TOKEN, name: "Acme", role: "agent" },
    } as never);
    vi.mocked(createClient).mockResolvedValue(bancoFalso({ contacts: () => null }) as never);
    const { DELETE } = await import("@/app/api/v1/contacts/[id]/route");
    const res = await DELETE(req(`/api/v1/contacts/${ALVO}`, "DELETE", undefined, false), ctxContato);
    expect(res.status).not.toBe(403);
    expect(vi.mocked(requireRole).mock.calls[0]?.[0]).toBe("agent");
  });

  it("token de agente de IA (actor:ai_agent) não administra, mesmo com role:admin", async () => {
    vi.mocked(validateBearerToken).mockResolvedValue({
      organizationId: ORG_TOKEN,
      role: "admin",
      actor: { type: "ai_agent", id: "run-1", role: "admin", api_token_id: TOKEN_ID },
      apiTokenId: TOKEN_ID,
      scopes: ["mcp:read", "mcp:write", "role:admin", "actor:ai_agent"],
      createdBy: DONO,
    });
    const db = bancoFalso({ user_organizations: () => [] });
    vi.mocked(createAdminClient).mockReturnValue(db as never);
    const { GET } = await import("@/app/api/v1/team/route");
    expect((await GET(req("/api/v1/team", "GET"))).status).toBe(403);
    expect(db.chamadas).toEqual([]);
  });

  it("POST /team/invite: pelo token a resposta NÃO traz o link de aceite; pela sessão traz", async () => {
    const db = bancoFalso({ user_organizations: () => [], organizations: () => ({ display_name: "Acme" }) });
    vi.mocked(createAdminClient).mockReturnValue(db as never);
    const { POST } = await import("@/app/api/v1/team/invite/route");
    const corpo = { invitations: [{ email: "novo@x.com", role: "agent" }] };

    comoToken("admin", ["mcp:write"]);
    const viaToken = await POST(req("/api/v1/team/invite", "POST", corpo));
    expect(viaToken.status).toBe(201);
    const t = (await viaToken.json()) as { data: { sent: Array<Record<string, unknown>> } };
    expect(t.data.sent).toHaveLength(1);
    expect(t.data.sent[0]).not.toHaveProperty("accept_url");
    expect(JSON.stringify(t)).not.toContain("SEGREDO");

    vi.mocked(requireRole).mockResolvedValue({
      ok: true,
      user: { id: DONO, idioma: "pt-BR", full_name: "Dono", email: "d@x.com" },
      org: { orgId: ORG_TOKEN, name: "Acme", role: "admin" },
    } as never);
    vi.mocked(createClient).mockResolvedValue(db as never);
    const viaSessao = await POST(req("/api/v1/team/invite", "POST", corpo, false));
    const s = (await viaSessao.json()) as { data: { sent: Array<{ accept_url?: string }> } };
    expect(s.data.sent[0]?.accept_url).toContain("SEGREDO");
  });

  /** Devoluções de vaga de CONVITE (a hora da organização) e de REENVIO, separadas por balde. */
  const devolvidas = (prefixo: string) =>
    vi.mocked(devolverRateLimit).mock.calls.filter(([bucket]) => String(bucket).startsWith(prefixo)).length;
  const reservadas = (prefixo: string) =>
    vi.mocked(checkRateLimit).mock.calls.filter(([bucket]) => String(bucket).startsWith(prefixo)).length;
  const bancoDeConvite = () => {
    const db = bancoFalso({ user_organizations: () => [], organizations: () => ({ display_name: "Acme" }) });
    vi.mocked(createAdminClient).mockReturnValue(db as never);
    comoToken("admin", ["mcp:write"]);
    return db;
  };
  const convidar = async (email: string) => {
    const { POST } = await import("@/app/api/v1/team/invite/route");
    return POST(req("/api/v1/team/invite", "POST", { invitations: [{ email, role: "agent" }] }));
  };

  it("POST /team/invite: acima do teto por hora da organização o e-mail NÃO sai (rate_limited) e a tentativa barrada não ocupa vaga", async () => {
    bancoDeConvite();
    vi.mocked(checkRateLimit).mockImplementation(
      async (bucket: string) => ({ allowed: !bucket.startsWith("convite:org:"), window_start: 111 }) as never,
    );
    const res = await convidar("a@x.com");
    const corpo = (await res.json()) as { data: { sent: unknown[]; failed: Array<{ reason: string }> } };
    expect(corpo.data.sent).toEqual([]);
    expect(corpo.data.failed[0]?.reason).toBe("rate_limited");
    expect(emitirConvite).not.toHaveBeenCalled();
    // a vaga é tomada por incremento atômico (que já barra); o incremento da barrada volta
    expect(reservadas("convite:org:")).toBe(1);
    expect(devolvidas("convite:org:")).toBe(1);
    vi.mocked(checkRateLimit).mockImplementation(async () => ({ allowed: true, window_start: 111 }) as never);
  });

  it("POST /team/invite: convite que sai FICA com a vaga gasta (nada devolvido)", async () => {
    bancoDeConvite();
    const res = await convidar("b@x.com");
    expect(res.status).toBe(201);
    expect(reservadas("convite:org:")).toBe(1);
    expect(devolvidas("convite:org:")).toBe(0);
  });

  it("POST /team/invite: convite recusado pelo plano DEVOLVE a vaga da hora; o enviado seguinte a gasta", async () => {
    bancoDeConvite();
    vi.mocked(emitirConvite).mockRejectedValueOnce({ code: "PT402", details: "usuarios" });
    const recusado = await convidar("a@x.com");
    const corpo = (await recusado.json()) as { data: { sent: unknown[]; failed: Array<{ email: string }> } };
    expect(corpo.data.sent).toEqual([]);
    expect(corpo.data.failed).toHaveLength(1);
    expect(reservadas("convite:org:")).toBe(1);
    expect(devolvidas("convite:org:")).toBe(1);

    await convidar("b@x.com");
    expect(reservadas("convite:org:")).toBe(2);
    expect(devolvidas("convite:org:")).toBe(1); // o segundo ficou com a vaga
  });

  it("POST /team/invite: erro inesperado na emissão DEVOLVE a vaga e a falha segue para cima", async () => {
    bancoDeConvite();
    vi.mocked(emitirConvite).mockRejectedValueOnce(new Error("banco caiu"));
    await expect(convidar("a@x.com")).rejects.toThrow("banco caiu");
    expect(devolvidas("convite:org:")).toBe(1);
  });

  it("POST /team/invite: e-mail que NÃO saiu (provedor recusou) devolve a vaga; o convite continua criado", async () => {
    bancoDeConvite();
    vi.mocked(emitirConvite).mockResolvedValueOnce({
      convite: { id: "inv-9", expires_at: "2099-01-01T00:00:00Z", email: "a@x.com" },
      accept_url: "https://app.example/team/accept-invite/SEGREDO",
      email_dispatched: false,
      email_error: "smtp recusou",
      renovado: false,
    } as never);
    const res = await convidar("a@x.com");
    const corpo = (await res.json()) as { data: { sent: Array<{ email_dispatched: boolean }> } };
    expect(res.status).toBe(201);
    expect(corpo.data.sent[0]?.email_dispatched).toBe(false);
    expect(devolvidas("convite:org:")).toBe(1);
  });

  it("POST /team/invite: quem já é membro não toma vaga nenhuma", async () => {
    const db = bancoFalso({
      user_organizations: () => [{ user_id: "membro-1" }],
      organizations: () => ({ display_name: "Acme" }),
    });
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (db as any).auth = { admin: { getUserById: async () => ({ data: { user: { email: "ja@x.com" } } }) } };
    vi.mocked(createAdminClient).mockReturnValue(db as never);
    comoToken("admin", ["mcp:write"]);
    const res = await convidar("JA@x.com");
    const corpo = (await res.json()) as { data: { failed: Array<{ reason: string }> } };
    expect(corpo.data.failed[0]?.reason).toBe("already_member");
    expect(reservadas("convite:org:")).toBe(0);
  });

  describe("reenvio de convite", () => {
    const INV = "12121212-1212-4212-8212-121212121212";
    const conviteAberto = () => ({
      id: INV,
      organization_id: ORG_TOKEN,
      email: "a@x.com",
      role: "agent",
      accepted_at: null,
      revoked_at: null,
      expires_at: "2099-01-01T00:00:00Z",
      resend_count: 0,
    });
    const reenviar = async () => {
      const db = bancoFalso({ team_invites: conviteAberto, organizations: () => ({ display_name: "Acme" }) });
      vi.mocked(createAdminClient).mockReturnValue(db as never);
      comoToken("admin", ["mcp:write"]);
      const { POST } = await import("@/app/api/v1/team/invites/[id]/resend/route");
      const res = await POST(req(`/api/v1/team/invites/${INV}/resend`, "POST"), { params: Promise.resolve({ id: INV }) });
      return { res, db };
    };
    const devolvidas = (prefixo: string) =>
      vi.mocked(devolverRateLimit).mock.calls.filter(([bucket]) => String(bucket).startsWith(prefixo)).length;
    const reservadas = (prefixo: string) =>
      vi.mocked(checkRateLimit).mock.calls.filter(([bucket]) => String(bucket).startsWith(prefixo)).length;

    it("segundo reenvio dentro de 10 min leva 429, nada é reenviado e a vaga da hora nem é tocada", async () => {
      vi.mocked(checkRateLimit).mockImplementation(
        async (bucket: string) => ({ allowed: !bucket.startsWith("reenvio:"), window_start: 111 }) as never,
      );
      const { res, db } = await reenviar();
      expect(res.status).toBe(429);
      expect(db.chamadas.some((c) => c.tabela === "team_invites" && c.op === "update")).toBe(false);
      expect(reservadas("convite:org:")).toBe(0);
      expect(devolvidas("reenvio:")).toBe(1); // a tentativa barrada não prolonga o intervalo
      vi.mocked(checkRateLimit).mockImplementation(async () => ({ allowed: true, window_start: 111 }) as never);
    });

    it("hora da organização cheia: 429 e o intervalo do convite volta (a falha não é do convite)", async () => {
      vi.mocked(checkRateLimit).mockImplementation(
        async (bucket: string) => ({ allowed: !bucket.startsWith("convite:org:"), window_start: 111 }) as never,
      );
      const { res } = await reenviar();
      expect(res.status).toBe(429);
      expect(devolvidas("reenvio:")).toBe(1);
      expect(devolvidas("convite:org:")).toBe(1); // o incremento da barrada
      vi.mocked(checkRateLimit).mockImplementation(async () => ({ allowed: true, window_start: 111 }) as never);
    });

    it("reenvio que falha (erro) devolve as DUAS vagas: o convite pode ser reenviado em seguida", async () => {
      vi.mocked(reenviarConvite).mockRejectedValueOnce(new Error("banco caiu"));
      await expect(reenviar()).rejects.toThrow("banco caiu");
      expect(devolvidas("reenvio:")).toBe(1);
      expect(devolvidas("convite:org:")).toBe(1);
    });

    it("reenvio recusado pelo plano devolve as duas vagas", async () => {
      vi.mocked(reenviarConvite).mockRejectedValueOnce({ code: "PT402", details: "usuarios" });
      const { res } = await reenviar();
      expect(res.status).toBe(402);
      expect(devolvidas("reenvio:")).toBe(1);
      expect(devolvidas("convite:org:")).toBe(1);
    });

    it("convite que mudou no meio (409) devolve as duas vagas", async () => {
      vi.mocked(reenviarConvite).mockResolvedValueOnce(null as never);
      const { res } = await reenviar();
      expect(res.status).toBe(409);
      expect(devolvidas("reenvio:")).toBe(1);
      expect(devolvidas("convite:org:")).toBe(1);
    });

    it("reenvio que sai fica com as duas vagas gastas", async () => {
      vi.mocked(reenviarConvite).mockResolvedValueOnce({
        convite: { ...conviteAberto(), last_sent_at: "2026-10-17T12:00:00Z", resend_count: 1 },
        accept_url: "https://app.example/team/accept-invite/SEGREDO",
        email_dispatched: true,
      } as never);
      const { res } = await reenviar();
      expect(res.status).toBe(200);
      expect(reservadas("reenvio:")).toBe(1);
      expect(reservadas("convite:org:")).toBe(1);
      expect(devolvidas("reenvio:")).toBe(0);
      expect(devolvidas("convite:org:")).toBe(0);
    });

    it("e-mail que não saiu devolve as duas vagas (nada foi enviado)", async () => {
      vi.mocked(reenviarConvite).mockResolvedValueOnce({
        convite: { ...conviteAberto(), last_sent_at: "2026-10-17T12:00:00Z", resend_count: 1 },
        accept_url: "https://app.example/team/accept-invite/SEGREDO",
        email_dispatched: false,
      } as never);
      const { res } = await reenviar();
      expect(res.status).toBe(200);
      expect(devolvidas("reenvio:")).toBe(1);
      expect(devolvidas("convite:org:")).toBe(1);
    });
  });
});

describe("o caminho de cookie não mudou", () => {
  it("sem Bearer, a rota pede o MESMO papel de antes via requireRole", async () => {
    vi.mocked(requireRole).mockResolvedValue({
      ok: true,
      user: { id: DONO, idioma: "pt-BR" },
      org: { orgId: ORG_TOKEN, name: "Acme", role: "admin" },
    } as never);
    vi.mocked(createClient).mockResolvedValue(bancoFalso({ user_organizations: () => [] }) as never);
    const { GET } = await import("@/app/api/v1/team/route");
    const res = await GET(req("/api/v1/team", "GET", undefined, false));
    expect(res.status).toBe(200);
    expect(vi.mocked(requireRole).mock.calls[0]?.[0]).toBe("manager");
    expect(validateBearerToken).not.toHaveBeenCalled();

    const { PATCH } = await import("@/app/api/v1/settings/organizacao/route");
    await PATCH(req("/api/v1/settings/organizacao", "PATCH", { display_name: "X" }, false));
    expect(vi.mocked(requireRole).mock.calls.at(-1)?.[0]).toBe("admin");
  });
});

describe("public-paths: só o caminho exato passa pelo proxy", () => {
  const U = "11111111-1111-4111-8111-111111111111";
  it("libera as rotas convertidas", () => {
    for (const p of [
      "/api/v1/team",
      "/api/v1/team/invite",
      "/api/v1/team/invites",
      `/api/v1/team/invites/${U}/resend`,
      `/api/v1/team/invites/${U}/revoke`,
      `/api/v1/team/${U}`,
      `/api/v1/team/${U}/role`,
      `/api/v1/team/${U}/revoke`,
      `/api/v1/team/${U}/reactivate`,
      "/api/v1/pipelines",
      `/api/v1/pipelines/${U}`,
      `/api/v1/pipelines/${U}/stages`,
      `/api/v1/pipelines/${U}/stages/${U}`,
      `/api/v1/pipelines/${U}/config`,
      "/api/v1/webhook-sources",
      `/api/v1/webhook-sources/${U}`,
      `/api/v1/webhook-sources/${U}/events`,
      "/api/v1/settings/organizacao",
      "/api/v1/leads",
      `/api/v1/leads/${U}/move`,
      `/api/v1/leads/${U}/win`,
      `/api/v1/leads/${U}/lose`,
      `/api/v1/contacts/${U}`,
      "/api/v1/contacts/merge",
      // Escrita por chave (02/12/2026): etiquetas de conversa (só PATCH, só `tags`) e produtos
      // (POST e PATCH, gerente). Prova em `tests/unit/api-escrita-por-chave.test.ts`.
      `/api/v1/conversations/${U}`,
      "/api/v1/products",
      `/api/v1/products/${U}`,
    ]) {
      expect(isPublicPath(p), p).toBe(true);
    }
  });

  it("não libera irmãos literais, sub-paths nem prefixos de carona", () => {
    for (const p of [
      // `/team/assignable` virou porta de LEITURA por token (Fase 11.9, 02/12/2026, prova em
      // `tests/unit/leituras-abertas-a-token-isolamento.test.ts`); o que segue fechado é o que vem depois dela.
      "/api/v1/team/assignable/x",
      // Sentinela: segmento literal qualquer depois de `/team` (só UUID e os nomes enumerados abrem).
      "/api/v1/team/qualquer",
      `/api/v1/team/${U}/interface`,
      "/api/v1/team/invites/x/resend",
      "/api/v1/pipelines/default",
      `/api/v1/pipelines/${U}/board`,
      `/api/v1/pipelines/${U}/agent-mapping`,
      `/api/v1/pipelines/${U}/stages/${U}/extra`,
      `/api/v1/pipelines/${U}/config/extra`,
      "/api/v1/webhook-sources/x",
      `/api/v1/webhook-sources/${U}/outro`,
      "/api/v1/settings/organizacao/extra",
      "/api/v1/settings/api-tokens",
      "/api/v1/leads/bulk",
      `/api/v1/leads/${U}/clone`,
      `/api/v1/contacts/${U}/consent`,
      "/api/v1/contacts/import",
      "/api/v1/contacts/duplicates",
      // Fechados de propósito na escrita por chave: lote, encerrar/assumir, fotos e planilha.
      "/api/v1/conversations/bulk",
      `/api/v1/conversations/${U}/close`,
      `/api/v1/conversations/${U}/claim`,
      `/api/v1/products/${U}/fotos`,
      "/api/v1/products/import",
    ]) {
      expect(isPublicPath(p), p).toBe(false);
    }
  });
});
