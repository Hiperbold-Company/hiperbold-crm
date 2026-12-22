/** A régua que não pôde ser lida não vira a régua padrão em silêncio. */
import { NextRequest } from "next/server";
import { describe, expect, it, vi } from "vitest";

const rpc = vi.fn();
vi.mock("@/lib/auth/require-role", () => ({
  requireRole: async () => ({ ok: true, org: { orgId: "org", role: "agent" }, user: { id: "u", locale: "pt-BR" } }),
}));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({ rpc }) }));
vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => ({
    from: () => ({
      select: () => ({
        eq: () => ({ maybeSingle: async () => ({ data: null, error: { message: "fora do ar" } }) }),
      }),
    }),
  }),
}));

describe("GET /api/v1/metrics/atrito", () => {
  it("erro ao ler a régua responde 500 e não calcula nada", async () => {
    const { GET } = await import("./route");
    const res = await GET(new NextRequest("http://localhost/api/v1/metrics/atrito"));
    expect(res.status).toBe(500);
    expect(rpc).not.toHaveBeenCalled();
  });
});
