import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

import { requirePlatformAdmin } from "@/lib/auth/requirePlatformAdmin";
import { createAdminClient } from "@/lib/supabase/admin";

import { GET } from "./route";
import { GET as GET_RESUMO } from "./resumo/route";

/**
 * Auditoria da plataforma (fase 2b): o NOME de quem agiu em cada linha (E18) e
 * o KPI "ações na semana" (E19). Só super-admin; uma leitura por ATOR DISTINTO
 * (nunca por linha); e nada de e-mail inteiro.
 */

vi.mock("@/lib/auth/requirePlatformAdmin", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/auth/requirePlatformAdmin")>()),
  requirePlatformAdmin: vi.fn(),
}));
vi.mock("@/lib/audit", () => ({ audit: vi.fn(async () => undefined) }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: vi.fn() }));

const ADMIN = "11111111-1111-4111-8111-111111111111";
const ANA = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const BIA = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const SEM_NOME = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const UM_CHAR = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";

function linha(id: string, ator: string | null) {
  return {
    id,
    organization_id: null,
    action: "tenant.updated",
    actor_user_id: ator,
    resource_type: null,
    resource_id: null,
    metadata: {},
    request_id: null,
    created_at: "2026-11-27T10:00:00Z",
    acting_as_platform_admin: true,
    bypassed_rls: true,
    organizations: null,
  };
}

function dubleAdmin(rows: unknown[], contagem: { count: number | null; error: { message: string } | null } = { count: 0, error: null }) {
  const filtros: Array<[string, unknown[]]> = [];
  const getUserById = vi.fn(async (id: string) => {
    if (id === ANA) return { data: { user: { id, email: "ana.souza@exemplo.com", user_metadata: { full_name: "Ana Souza" } } }, error: null };
    if (id === BIA) return { data: { user: { id, email: "bia@exemplo.com", user_metadata: {} } }, error: null };
    if (id === UM_CHAR) return { data: { user: { id, email: "x@y.io", user_metadata: {} } }, error: null };
    if (id === SEM_NOME) return { data: { user: null }, error: { message: "not found", status: 404 } };
    return { data: { user: null }, error: { message: "?" } };
  });
  const b: Record<string, unknown> = {};
  for (const m of ["select", "order", "limit", "or", "in", "eq", "gte", "lte"]) {
    b[m] = (...args: unknown[]) => {
      filtros.push([m, args]);
      return b;
    };
  }
  b.then = (resolve: (v: unknown) => unknown) =>
    Promise.resolve({ data: rows, error: null, count: contagem.count, ...(contagem.error ? { error: contagem.error } : {}) }).then(resolve);
  return { admin: { from: vi.fn(() => b), auth: { admin: { getUserById } } }, getUserById, filtros };
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(requirePlatformAdmin).mockResolvedValue({ user: { id: ADMIN } } as never);
});

describe("GET /api/v1/admin/audit — nome do ator", () => {
  it("recusa quem não é platform admin (403) sem abrir o banco", async () => {
    vi.mocked(requirePlatformAdmin).mockRejectedValue(new Error("nope"));

    const res = await GET(new NextRequest("http://localhost/api/v1/admin/audit"));

    expect(res.status).toBe(403);
    expect(createAdminClient).not.toHaveBeenCalled();
  });

  it("devolve o nome do ator; sem nome, só o e-mail mascarado; ator inexistente, nenhum dos dois", async () => {
    const { admin } = dubleAdmin([linha("1", ANA), linha("2", BIA), linha("3", SEM_NOME), linha("4", null)]);
    vi.mocked(createAdminClient).mockReturnValue(admin as never);

    const body = (await (await GET(new NextRequest("http://localhost/api/v1/admin/audit"))).json()) as {
      data: Array<{ id: string; actor_name: string | null; actor_email_masked: string | null }>;
    };
    const por = (id: string) => body.data.find((r) => r.id === id)!;

    expect(por("1")).toMatchObject({ actor_name: "Ana Souza", actor_email_masked: "a***@e***.com" });
    expect(por("2")).toMatchObject({ actor_name: null, actor_email_masked: "b***@e***.com" });
    expect(por("3")).toMatchObject({ actor_name: null, actor_email_masked: null });
    expect(por("4")).toMatchObject({ actor_name: null, actor_email_masked: null });
  });

  it("e-mail com parte local de 1 caractere também sai mascarado, sem o domínio inteiro", async () => {
    const { admin } = dubleAdmin([linha("1", UM_CHAR)]);
    vi.mocked(createAdminClient).mockReturnValue(admin as never);

    const texto = await (await GET(new NextRequest("http://localhost/api/v1/admin/audit"))).text();
    const body = JSON.parse(texto) as { data: Array<{ actor_email_masked: string | null }> };

    expect(body.data[0]!.actor_email_masked).toBe("x***@y***.io");
    expect(texto).not.toContain("x@y.io");
  });

  it("no máximo 50 atores são resolvidos por página; os outros ficam só com o id", async () => {
    const ids = Array.from({ length: 60 }, (_, i) => `eeeeeeee-eeee-4eee-8eee-${String(i).padStart(12, "0")}`);
    const { admin, getUserById } = dubleAdmin(ids.map((id, i) => linha(String(i), id)));
    vi.mocked(createAdminClient).mockReturnValue(admin as never);

    const body = (await (await GET(new NextRequest("http://localhost/api/v1/admin/audit?limit=100"))).json()) as {
      data: Array<{ actor_user_id: string; actor_email_masked: string | null }>;
    };

    expect(getUserById).toHaveBeenCalledTimes(50);
    expect(body.data).toHaveLength(60);
    expect(body.data[59]!.actor_email_masked).toBeNull();
    expect(body.data[59]!.actor_user_id).toBe(ids[59]);
  });

  it("nunca devolve o e-mail inteiro", async () => {
    const { admin } = dubleAdmin([linha("1", ANA)]);
    vi.mocked(createAdminClient).mockReturnValue(admin as never);

    const texto = await (await GET(new NextRequest("http://localhost/api/v1/admin/audit"))).text();

    expect(texto).not.toContain("ana.souza@exemplo.com");
  });

  it("uma leitura por ator distinto, não por linha", async () => {
    const { admin, getUserById } = dubleAdmin([linha("1", ANA), linha("2", ANA), linha("3", ANA), linha("4", BIA)]);
    vi.mocked(createAdminClient).mockReturnValue(admin as never);

    await GET(new NextRequest("http://localhost/api/v1/admin/audit"));

    expect(getUserById).toHaveBeenCalledTimes(2);
  });
});

describe("GET /api/v1/admin/audit/resumo — ações na semana", () => {
  it("recusa quem não é platform admin (403) sem abrir o banco", async () => {
    vi.mocked(requirePlatformAdmin).mockRejectedValue(new Error("nope"));

    const res = await GET_RESUMO();

    expect(res.status).toBe(403);
    expect(createAdminClient).not.toHaveBeenCalled();
  });

  it("conta só os últimos 7 dias e devolve só o número", async () => {
    const { admin, filtros } = dubleAdmin([], { count: 42, error: null });
    vi.mocked(createAdminClient).mockReturnValue(admin as never);
    const antes = Date.now();

    const res = await GET_RESUMO();

    expect(res.status).toBe(200);
    const body = (await res.json()) as { data: { acoes_na_semana: number; desde: string } };
    expect(body.data.acoes_na_semana).toBe(42);
    const gte = filtros.find(([m]) => m === "gte")!;
    expect(gte[1][0]).toBe("created_at");
    const desde = new Date(gte[1][1] as string).getTime();
    expect(antes - desde).toBeGreaterThanOrEqual(7 * 24 * 3600_000 - 5_000);
    expect(antes - desde).toBeLessThanOrEqual(7 * 24 * 3600_000 + 5_000);
  });

  it("erro do banco é 500, nunca um zero que parece verdade", async () => {
    const { admin } = dubleAdmin([], { count: null, error: { message: "boom" } });
    vi.mocked(createAdminClient).mockReturnValue(admin as never);

    const res = await GET_RESUMO();

    expect(res.status).toBe(500);
    // A mensagem do banco não vai para o cliente.
    expect(JSON.stringify(await res.json())).not.toContain("boom");
  });
});
