/**
 * TETO DE LEITURA POR CHAVE nas rotas que chamam `resolveAuthDual` direto (e no
 * GET inline de `/api/v1/contacts`). Antes, só as leituras de administração
 * (`autorizarAdministracao`) contavam; estas liam sem teto.
 *
 * A porta é a REAL (`resolveAuthDual` / `resolveContactsAuth` → `tetoDeLeituraDoToken`,
 * baldes próprios `api:leitura:*`, 300/min por chave e 1500/min por empresa,
 * separados da cota do `/api/mcp`); falsos são só a borda: o autenticador do token, a sessão, o
 * contador (`checkRateLimit`) e a camada que lê dado — para provar que o 429 sai
 * ANTES de ler.
 *
 * Negócio (`/api/v1/leads/[id]`) só tem PATCH por chave — não há GET de negócio
 * por chave neste caminho; o representante extra é a prospecção.
 *
 * A cerca estrutural é `rotas-bearer-aplicam-teto-de-leitura.test.ts`.
 */
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { checkRateLimit } from "@/lib/ai/dispatcher/rate-limit";
import { autorizarAdministracao } from "@/lib/api/auth-dual-admin";
import { resolveAuthDual } from "@/lib/api/auth-dual";
import { requireRole } from "@/lib/auth/require-role";
import type { Role } from "@/lib/auth/types";
import { validateBearerToken } from "@/lib/mcp/auth";
import { createAdminClient } from "@/lib/supabase/admin";
import { verificarTetoMcp } from "@/lib/mcp/rate-limit";
import { limitesComCacheCurto } from "@/lib/billing/planos/limites-com-cache-curto";
import { listContactsHandler } from "@/app/api/v1/contacts/_handler";
import { listaTiposDeAtendimento } from "@/lib/agenda/consulta";
import { getRequestPool } from "@/lib/agent-engine/db/request-pool";

vi.mock("@/lib/billing/planos/limites-com-cache-curto", () => ({
  limitesComCacheCurto: vi.fn(async () => ({ limites: {}, leituraFalhou: false })),
}));
vi.mock("@/lib/api/plano-da-api", () => ({ recusaDoPlanoSemApi: vi.fn(async () => null) }));
vi.mock("@/lib/auth/require-role", () => ({ requireRole: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({ createClient: vi.fn(async () => ({})) }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: vi.fn(() => ({})) }));
vi.mock("@/lib/impersonate/support", () => ({ requireSupportWrite: vi.fn(async () => null) }));
vi.mock("@/lib/audit", () => ({ audit: vi.fn(async () => undefined), isServiceRoleConfigured: () => true }));
vi.mock("@/lib/ai/dispatcher/rate-limit", () => ({
  checkRateLimit: vi.fn(),
  peekRateLimit: vi.fn(async () => 0),
  devolverRateLimit: vi.fn(async () => undefined),
}));
vi.mock("@/lib/mcp/auth", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/lib/mcp/auth")>();
  return { ...real, validateBearerToken: vi.fn() };
});
vi.mock("@/lib/mcp/visibilidade-do-token", () => ({
  exigirVisibilidadeDoToken: vi.fn(async () => undefined),
  tokenSemVisaoDeDonoNaOrganizacao: vi.fn(async () => false),
}));
vi.mock("@/lib/campos/filtro-restrito", () => ({ recusaDoFiltroPorCampoRestrito: vi.fn(async () => null) }));
vi.mock("@/app/api/v1/contacts/_handler", () => ({
  listContactsHandler: vi.fn(async () => ({ contacts: [], cursor: null, has_more: false })),
  createContactHandler: vi.fn(),
}));
vi.mock("@/lib/agenda/consulta", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/lib/agenda/consulta")>();
  return { ...real, listaTiposDeAtendimento: vi.fn(async () => ({ ok: true, tipos: [] })) };
});
vi.mock("@/lib/agent-engine/db/request-pool", () => ({
  getRequestPool: vi.fn(() => ({ query: vi.fn(async () => ({ rows: [] })) })),
}));
vi.mock("@/lib/prospecting/config-padrao", () => ({ configPadraoDaOrganizacao: vi.fn(async () => null) }));
vi.mock("@/lib/prospecting/provedor", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/lib/prospecting/provedor")>();
  return { ...real, provedorExigeCredencialDaOrganizacao: vi.fn(async () => false) };
});

const ORG = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const TOKEN_ID = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const USER = "a1a1a1a1-0000-4000-8000-000000000001";

function comoToken(role: Role = "admin", tipo: "api_token" | "ai_agent" = "api_token") {
  vi.mocked(validateBearerToken).mockResolvedValue({
    organizationId: ORG,
    role,
    actor: tipo === "ai_agent" ? { type: "ai_agent", id: "agente", api_token_id: TOKEN_ID } : { type: "api_token", id: TOKEN_ID, role },
    apiTokenId: TOKEN_ID,
    scopes: ["mcp:read", "mcp:write", "contacts:read", `role:${role}`],
    createdBy: USER,
  } as never);
}

function comoSessao() {
  vi.mocked(requireRole).mockResolvedValue({
    ok: true,
    user: { id: USER, idioma: "pt-BR" },
    org: { orgId: ORG, role: "admin", timezone: null },
  } as never);
}

/** Contador falso: `estoura` diz qual balde recusa. */
function contador(estoura?: "api:leitura:tok:" | "api:leitura:org:") {
  vi.mocked(checkRateLimit).mockImplementation(
    async (balde: string, limite: number) =>
      ({
        allowed: !(estoura && balde.startsWith(estoura)),
        count: estoura && balde.startsWith(estoura) ? limite + 1 : 1,
        limit: limite,
        window_sec: 60,
      }) as never,
  );
}

const baldes = () => vi.mocked(checkRateLimit).mock.calls.map(([b]) => b);

const comBearer = (url: string, method = "GET") =>
  new NextRequest(url, { method, headers: { authorization: "Bearer dsk_teste_segredo" } });
const semNada = (url: string) => new NextRequest(url);

interface Rota {
  caminho: string;
  carregar: () => Promise<{ GET: (req: NextRequest) => Promise<Response> }>;
  /** A camada que LÊ o dado: não pode ser chamada quando o teto recusa. */
  leu: () => boolean;
}

const ROTAS: Rota[] = [
  {
    caminho: "/api/v1/contacts",
    carregar: () => import("@/app/api/v1/contacts/route"),
    leu: () => vi.mocked(listContactsHandler).mock.calls.length > 0,
  },
  {
    caminho: "/api/v1/agenda/tipos",
    carregar: () => import("@/app/api/v1/agenda/tipos/route"),
    leu: () => vi.mocked(listaTiposDeAtendimento).mock.calls.length > 0,
  },
  {
    caminho: "/api/v1/prospecting",
    carregar: () => import("@/app/api/v1/prospecting/route"),
    leu: () => vi.mocked(getRequestPool).mock.calls.length > 0,
  },
];

beforeEach(() => {
  vi.clearAllMocks();
  contador();
});

describe("GET por chave nas rotas de resolveAuthDual conta no teto de leitura da API", () => {
  it.each(ROTAS)("$caminho: chave estourada → 429 com Retry-After e X-RateLimit-*, sem ler dado", async (rota) => {
    comoToken();
    contador("api:leitura:tok:");
    const { GET } = await rota.carregar();

    const res = await GET(comBearer(`http://localhost${rota.caminho}`));
    expect(res.status).toBe(429);
    expect(res.headers.get("Retry-After")).toBe("60");
    expect(res.headers.get("X-RateLimit-Limit")).toBe("300");
    expect(res.headers.get("X-RateLimit-Remaining")).toBe("0");
    expect(rota.leu()).toBe(false);
    // Recusada pelo teto da chave, não gasta a cota da organização.
    expect(baldes()).toEqual([`api:leitura:tok:${TOKEN_ID}`]);
  });

  it.each(ROTAS)("$caminho: organização estourada → 429 com o teto da organização", async (rota) => {
    comoToken();
    contador("api:leitura:org:");
    const { GET } = await rota.carregar();

    const res = await GET(comBearer(`http://localhost${rota.caminho}`));
    expect(res.status).toBe(429);
    expect(res.headers.get("X-RateLimit-Limit")).toBe("1500");
    expect(rota.leu()).toBe(false);
  });

  it.each(ROTAS)("$caminho: chave dentro do limite lê normal, contada UMA vez nos baldes de leitura", async (rota) => {
    comoToken();
    const { GET } = await rota.carregar();

    const res = await GET(comBearer(`http://localhost${rota.caminho}`));
    expect(res.status).toBe(200);
    expect(rota.leu()).toBe(true);
    expect(baldes()).toEqual([`api:leitura:tok:${TOKEN_ID}`, `api:leitura:org:${ORG}`]);
  });

  it.each(ROTAS)("$caminho: sessão por cookie não chama o limitador", async (rota) => {
    comoSessao();
    const { GET } = await rota.carregar();

    const res = await GET(semNada(`http://localhost${rota.caminho}`));
    expect(res.status).toBe(200);
    expect(rota.leu()).toBe(true);
    expect(checkRateLimit).not.toHaveBeenCalled();
  });
});

describe("a mesma requisição nunca conta duas vezes", () => {
  const opcoes = { requestId: "r", resource: "x", role: "viewer" as Role, scope: "mcp:read" };

  it("escrita (POST) por resolveAuthDual não conta no teto de leitura — tem o teto de escrita da rota", async () => {
    comoToken();
    const authz = await resolveAuthDual(comBearer("http://localhost/api/v1/x", "POST"), opcoes);
    expect(authz.ok).toBe(true);
    expect(checkRateLimit).not.toHaveBeenCalled();
  });

  it("dispensa explícita (`tetoDeLeitura: false`) não conta", async () => {
    comoToken();
    const authz = await resolveAuthDual(comBearer("http://localhost/api/v1/x"), { ...opcoes, tetoDeLeitura: false });
    expect(authz.ok).toBe(true);
    expect(checkRateLimit).not.toHaveBeenCalled();
  });

  it("leitura por autorizarAdministracao conta UMA vez (o centro é dispensado)", async () => {
    comoToken();
    const authz = await autorizarAdministracao(comBearer("http://localhost/api/v1/x"), {
      requestId: "r",
      resource: "x",
      role: "viewer",
      escrita: false,
    });
    expect(authz.ok).toBe(true);
    expect(baldes()).toEqual([`api:leitura:tok:${TOKEN_ID}`, `api:leitura:org:${ORG}`]);
  });

  it("token de agente recusado na administração não gasta cota", async () => {
    comoToken("admin", "ai_agent");
    const authz = await autorizarAdministracao(comBearer("http://localhost/api/v1/x"), {
      requestId: "r",
      resource: "x",
      role: "viewer",
      escrita: false,
    });
    expect(authz.ok).toBe(false);
    expect(checkRateLimit).not.toHaveBeenCalled();
  });

  it("GET do avatar por chave conta só no teto de escrita, fora dos baldes de leitura", async () => {
    comoToken();
    const { GET } = await import("@/app/api/v1/contacts/[id]/avatar/route");
    // A guarda de contato pessoal (primeiro cliente) acha a ficha. O da rota não tem `from`: a leitura do contato
    // lança DEPOIS dos tetos, que é o que se mede.
    const ficha: Record<string, unknown> = {
      select: () => ficha,
      eq: () => ficha,
      maybeSingle: async () => ({ data: { id: "x" }, error: null }),
    };
    vi.mocked(createAdminClient).mockReturnValueOnce({ from: () => ficha } as never);
    await GET(comBearer("http://localhost/api/v1/contacts/dddddddd-dddd-4ddd-8ddd-dddddddddddd/avatar"), {
      params: Promise.resolve({ id: "dddddddd-dddd-4ddd-8ddd-dddddddddddd" }),
    }).catch(() => undefined);
    expect(baldes().some((b) => b.startsWith("mcp:") || b.startsWith("api:leitura:"))).toBe(false);
    expect(baldes()).toContain(`contacts:tok:${TOKEN_ID}`);
  });
});

describe("a leitura REST e o /api/mcp não dividem cota", () => {
  const opcoes = { requestId: "r", resource: "x", role: "viewer" as Role, scope: "mcp:read" };

  /** Contador falso COM estado: janela fixa por balde, como o `checkRateLimit` real. */
  function contadorComEstado() {
    const contagem = new Map<string, number>();
    vi.mocked(checkRateLimit).mockImplementation(async (balde: string, limite: number) => {
      const n = (contagem.get(balde) ?? 0) + 1;
      contagem.set(balde, n);
      return { allowed: n <= limite, count: n, limit: limite, window_sec: 60 } as never;
    });
  }

  const lerPelaApi = () => resolveAuthDual(comBearer("http://localhost/api/v1/x"), opcoes);
  const lerPeloMcp = () =>
    verificarTetoMcp({ apiTokenId: TOKEN_ID, organizationId: ORG, mcpReqMinDoPlano: undefined } as never, "read");

  it("a chave lê 300 vezes pela API, a 301ª leva 429 — e o MCP da mesma chave segue liberado", async () => {
    comoToken();
    contadorComEstado();
    for (let i = 0; i < 300; i++) expect((await lerPelaApi()).ok).toBe(true);

    const recusada = await lerPelaApi();
    expect(recusada.ok).toBe(false);
    if (!recusada.ok) {
      expect(recusada.response.status).toBe(429);
      expect(recusada.response.headers.get("X-RateLimit-Limit")).toBe("300");
    }
    expect(baldes().some((b) => b.startsWith("mcp:"))).toBe(false);

    await expect(lerPeloMcp()).resolves.toBeUndefined();
  });

  it("o MCP no teto (60) não tira nenhuma leitura da API", async () => {
    comoToken();
    contadorComEstado();
    for (let i = 0; i < 60; i++) await lerPeloMcp();
    await expect(lerPeloMcp()).rejects.toThrow(/Teto de chamadas do MCP/);
    expect(baldes().some((b) => b.startsWith("api:leitura:"))).toBe(false);

    expect((await lerPelaApi()).ok).toBe(true);
  });

  it("empresa com mcp_req_min 30 no plano ainda lê 300 por minuto pela API", async () => {
    vi.mocked(limitesComCacheCurto).mockResolvedValue({ limites: { mcp_req_min: 30, acesso_api: 1 }, leituraFalhou: false } as never);
    comoToken();
    contadorComEstado();
    for (let i = 0; i < 300; i++) expect((await lerPelaApi()).ok).toBe(true);
    expect((await lerPelaApi()).ok).toBe(false);
  });
});
