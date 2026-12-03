// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";

import { exigirPermissao } from "@/lib/permissoes/servidor";
import { createAdminClient } from "@/lib/supabase/admin";
import { createClient } from "@/lib/supabase/server";
import { GET } from "./route";

vi.mock("@/lib/permissoes/servidor", () => ({ exigirPermissao: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({ createClient: vi.fn() }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: vi.fn() }));

const ORG = "22222222-2222-4222-8222-222222222222";
const AUTOR = "11111111-1111-4111-8111-111111111111";

/** Filtros que a consulta recebeu + as linhas que o banco devolve. */
function bancos(linhas: Array<Record<string, unknown>>) {
  const filtros: Array<[string, unknown]> = [];
  const consulta = {
    select: vi.fn().mockReturnThis(),
    eq: vi.fn((c: string, v: unknown) => {
      filtros.push([c, v]);
      return consulta;
    }),
    order: vi.fn().mockReturnThis(),
    limit: vi.fn(async () => ({ data: linhas, error: null })),
  };
  const from = vi.fn((tabela: string) => {
    expect(tabela).toBe("import_batches");
    return consulta;
  });
  vi.mocked(createClient).mockResolvedValue({ from } as never);

  const admin = {
    from: vi.fn((tabela: string) => {
      expect(tabela).toBe("user_organizations");
      const c = {
        select: vi.fn().mockReturnThis(),
        eq: vi.fn().mockReturnThis(),
        in: vi.fn(async () => ({ data: [{ user_id: AUTOR }], error: null })),
      };
      return c;
    }),
    auth: {
      admin: {
        getUserById: vi.fn(async () => ({
          data: { user: { email: "ana@example.com", user_metadata: { full_name: "Ana Souza" } } },
        })),
      },
    },
  };
  vi.mocked(createAdminClient).mockReturnValue(admin as never);
  return { filtros, admin };
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(exigirPermissao).mockResolvedValue({
    ok: true,
    user: { id: AUTOR },
    org: { orgId: ORG, role: "agent" },
  } as never);
});

describe("GET /api/v1/contacts/imports", () => {
  it("devolve só kind=contacts da organização da sessão, com o nome de quem importou", async () => {
    const { filtros } = bancos([
      {
        id: "l1",
        filename: "clientes.csv",
        status: "completed",
        total_rows: 10,
        successful_rows: 8,
        failed_rows: 1,
        conflict_rows: 1,
        created_by: AUTOR,
        created_at: "2026-12-01T10:00:00Z",
        completed_at: "2026-12-01T10:00:05Z",
      },
    ]);
    const r = await GET();
    expect(r.status).toBe(200);
    const { data } = (await r.json()) as { data: Array<Record<string, unknown>> };
    expect(filtros).toEqual(
      expect.arrayContaining([["organization_id", ORG], ["kind", "contacts"]]),
    );
    expect(data).toHaveLength(1);
    expect(data[0]).toMatchObject({ id: "l1", successful_rows: 8, created_by_name: "Ana Souza" });
    // O id cru do autor não sai na resposta.
    expect(data[0]).not.toHaveProperty("created_by");
  });

  it("sem a permissão contatos.importar: recusado e nada é lido", async () => {
    const recusa = new Response(JSON.stringify({ error: { code: "forbidden" } }), { status: 403 });
    vi.mocked(exigirPermissao).mockResolvedValue({ ok: false, response: recusa } as never);
    const r = await GET();
    expect(r.status).toBe(403);
    expect(exigirPermissao).toHaveBeenCalledWith("contatos.importar", expect.anything());
    expect(createClient).not.toHaveBeenCalled();
  });

  it("não resolver o nome não derruba o histórico: created_by_name vem null", async () => {
    bancos([
      {
        id: "l1", filename: "a.csv", status: "completed", total_rows: 1, successful_rows: 1,
        failed_rows: 0, conflict_rows: 0, created_by: AUTOR,
        created_at: "2026-12-01T10:00:00Z", completed_at: null,
      },
    ]);
    vi.mocked(createAdminClient).mockImplementation(() => {
      throw new Error("sem chave de serviço");
    });
    const r = await GET();
    expect(r.status).toBe(200);
    const { data } = (await r.json()) as { data: Array<{ created_by_name: string | null }> };
    expect(data[0]!.created_by_name).toBeNull();
  });

  it("sem full_name o nome vem null: o e-mail do usuário nunca vai para a resposta", async () => {
    const { admin } = bancos([
      {
        id: "l1", filename: "a.csv", status: "completed", total_rows: 1, successful_rows: 1,
        failed_rows: 0, conflict_rows: 0, created_by: AUTOR,
        created_at: "2026-12-01T10:00:00Z", completed_at: null,
      },
    ]);
    admin.auth.admin.getUserById.mockResolvedValue({
      data: { user: { email: "ana@example.com", user_metadata: {} } },
    } as never);
    const r = await GET();
    const corpo = await r.text();
    expect(corpo).not.toContain("ana@example.com");
    expect((JSON.parse(corpo) as { data: Array<{ created_by_name: string | null }> }).data[0]!.created_by_name).toBeNull();
  });
});
