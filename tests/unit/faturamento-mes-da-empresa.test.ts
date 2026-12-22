/** Sem datas na chamada, o relatório abre no mês do calendário da empresa, não no de UTC. */
import { NextRequest } from "next/server";
import { afterEach, describe, expect, it, vi } from "vitest";

import { mesAteHoje } from "@/lib/relatorios/mes-da-empresa";

const rpc = vi.fn(async (_fn: string, _args: Record<string, unknown>) => ({ data: {}, error: null }));
vi.mock("@/lib/auth/require-role", () => ({
  requireRole: async () => ({ ok: true, org: { orgId: "org", role: "manager" }, user: { id: "u", idioma: "pt-BR" } }),
}));
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    rpc,
    from: () => ({
      select: () => ({
        eq: () => ({ maybeSingle: async () => ({ data: { timezone: "America/Sao_Paulo" }, error: null }) }),
      }),
    }),
  }),
}));

// 1º de outubro às 01h UTC é 30 de setembro, 22h, em São Paulo.
const VIRADA = new Date("2026-10-01T01:00:00Z");
afterEach(() => vi.useRealTimers());

describe("mês da empresa", () => {
  it("a virada do mês segue o fuso", () => {
    expect(mesAteHoje("America/Sao_Paulo", VIRADA)).toEqual({ de: "2026-09-01", ate: "2026-09-30" });
    expect(mesAteHoje("UTC", VIRADA)).toEqual({ de: "2026-10-01", ate: "2026-10-01" });
  });
  it("a rota sem datas pede à função o mês da empresa", async () => {
    vi.useFakeTimers({ now: VIRADA });
    const { GET } = await import("@/app/api/v1/reports/financeiro/route");
    const res = await GET(new NextRequest("http://localhost/api/v1/reports/financeiro"));
    expect(res.status).toBe(200);
    expect(rpc.mock.calls[0]![1]).toMatchObject({ p_de: "2026-09-01", p_ate: "2026-09-30" });
  });
});
