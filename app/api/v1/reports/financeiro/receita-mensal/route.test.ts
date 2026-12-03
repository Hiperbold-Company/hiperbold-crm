/**
 * GET /api/v1/reports/financeiro/receita-mensal — a série dos 12 meses.
 *
 * A soma é do banco (`fn_receita_ganha_mensal`); aqui se prova o que a rota faz:
 * organização da SESSÃO, recorte repassado, 12 meses completos com zero onde o
 * banco não devolveu linha, e fuso/recorte inválidos recusados antes da leitura.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

import { requireRole } from "@/lib/auth/require-role";
import { createClient } from "@/lib/supabase/server";

vi.mock("@/lib/auth/require-role", () => ({ requireRole: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({ createClient: vi.fn() }));

const ORG = "22222222-2222-4222-8222-222222222222";
const USER = "11111111-1111-4111-8111-111111111111";
const FUNIL = "44444444-4444-4444-8444-444444444444";

function sessao(role = "manager") {
  vi.mocked(requireRole).mockResolvedValue({
    ok: true,
    user: { id: USER },
    org: { orgId: ORG, name: "Org", role },
  } as never);
}

function rpcDevolvendo(linhas: unknown[]) {
  const rpc = vi.fn(async () => ({ data: linhas, error: null }));
  vi.mocked(createClient).mockResolvedValue({ rpc } as never);
  return rpc;
}

async function chamar(query = "") {
  const { GET } = await import("./route");
  const res = await GET(
    new NextRequest(`http://localhost/api/v1/reports/financeiro/receita-mensal${query}`),
  );
  return { status: res.status, corpo: (await res.json()) as { data?: Record<string, unknown> } };
}

beforeEach(() => vi.clearAllMocks());

describe("GET receita-mensal", () => {
  it("chama o banco com a organização da sessão e devolve 12 meses, com zeros", async () => {
    sessao();
    const rpc = rpcDevolvendo([
      { mes: "2026-06-01", receita_cents: 5000, meta_cents: 9000, currency: "BRL" },
    ]);
    const { status, corpo } = await chamar("?tz=UTC");
    expect(status).toBe(200);
    expect(rpc).toHaveBeenCalledWith(
      "fn_receita_ganha_mensal",
      expect.objectContaining({ p_org: ORG, p_meses: 12, p_tz: "UTC" }),
    );
    const meses = corpo.data?.meses as Array<{ mes: string; receita_cents: number }>;
    expect(meses).toHaveLength(12);
    expect(meses.filter((m) => m.receita_cents === 0)).toHaveLength(11);
    expect(corpo.data?.tem_meta).toBe(true);
    expect(corpo.data?.moeda).toBe("BRL");
  });

  it("sem nenhuma meta no período: tem_meta é false (a linha não é desenhada)", async () => {
    sessao();
    rpcDevolvendo([]);
    const { corpo } = await chamar();
    expect(corpo.data?.tem_meta).toBe(false);
  });

  it("repassa o recorte de funil; organization_id da query é ignorado", async () => {
    sessao();
    const rpc = rpcDevolvendo([]);
    await chamar(`?pipeline_id=${FUNIL}&organization_id=outra`);
    expect(rpc).toHaveBeenCalledWith(
      "fn_receita_ganha_mensal",
      expect.objectContaining({ p_org: ORG, p_pipeline: FUNIL }),
    );
  });

  it("fuso inexistente e funil inválido são recusados antes de qualquer leitura", async () => {
    sessao();
    const rpc = rpcDevolvendo([]);
    expect((await chamar("?tz=Marte/Olympus")).status).toBe(422);
    expect((await chamar("?pipeline_id=nao-e-uuid")).status).toBe(422);
    expect(rpc).not.toHaveBeenCalled();
  });

  it("atendente não recorta por outra pessoa", async () => {
    sessao("agent");
    const rpc = rpcDevolvendo([]);
    const { status } = await chamar("?owner_user_id=99999999-9999-4999-8999-999999999999");
    expect(status).toBe(403);
    expect(rpc).not.toHaveBeenCalled();
  });
});
