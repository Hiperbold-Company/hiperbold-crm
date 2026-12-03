/**
 * Faturamento com filtro por funil e atendente (Leva 2, A8).
 *
 * Roda o Route Handler REAL; só a sessão e o cliente Supabase são dublês. O que
 * se prova: os filtros chegam à RPC como `p_pipeline`/`p_owner`; sem filtro a
 * RPC recebe nulos; id que não é uuid é 422 sem chamar o banco; e abaixo de
 * gerente ninguém recorta pelo atendente de OUTRA pessoa.
 */
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { requireRole } from "@/lib/auth/require-role";
import { createClient } from "@/lib/supabase/server";

vi.mock("@/lib/auth/require-role", () => ({ requireRole: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({ createClient: vi.fn() }));

import { GET } from "@/app/api/v1/reports/financeiro/route";
import { recorteNaQuery } from "@/app/app/faturamento/_client";

const ORG = "f2a80000-0000-4000-8000-000000000001";
const EU = "f2a80000-0000-4000-8000-0000000000a1";
const OUTRO = "f2a80000-0000-4000-8000-0000000000a2";
const FUNIL = "f2a80000-0000-4000-8000-0000000000f1";

let rpcs: Array<{ fn: string; args: Record<string, unknown> }>;

const sessao = (role: string) =>
  vi.mocked(requireRole).mockResolvedValue({
    ok: true,
    org: { orgId: ORG, role },
    user: { id: EU, idioma: "pt-BR" },
  } as never);

const chamar = (query = "") =>
  GET(
    new NextRequest(`http://localhost/api/v1/reports/financeiro?de=2026-11-01&ate=2026-11-30${query}`),
  );

beforeEach(() => {
  rpcs = [];
  vi.mocked(requireRole).mockReset();
  vi.mocked(createClient).mockReset();
  vi.mocked(createClient).mockResolvedValue({
    rpc: async (fn: string, args: Record<string, unknown>) => {
      rpcs.push({ fn, args });
      return { data: { faturado_cents: 0 }, error: null };
    },
  } as never);
});

describe("GET /api/v1/reports/financeiro com filtros", () => {
  it("sem filtro chama a RPC com os dois recortes nulos", async () => {
    sessao("manager");
    const res = await chamar();
    expect(res.status).toBe(200);
    expect(rpcs).toHaveLength(1);
    expect(rpcs[0]?.args).toMatchObject({
      p_org: ORG,
      p_de: "2026-11-01",
      p_ate: "2026-11-30",
      p_pipeline: null,
      p_owner: null,
    });
  });

  it("gerente repassa funil e atendente à RPC", async () => {
    sessao("manager");
    const res = await chamar(`&pipeline_id=${FUNIL}&owner_user_id=${OUTRO}`);
    expect(res.status).toBe(200);
    expect(rpcs[0]?.args).toMatchObject({ p_pipeline: FUNIL, p_owner: OUTRO, p_org: ORG });
  });

  it("a organização é a da sessão, nunca a da query", async () => {
    sessao("manager");
    await chamar(`&organization_id=${EU}&p_org=${EU}`);
    expect(rpcs[0]?.args.p_org).toBe(ORG);
  });

  it("atendente pode recortar por si mesmo e pelo funil", async () => {
    sessao("agent");
    const res = await chamar(`&pipeline_id=${FUNIL}&owner_user_id=${EU}`);
    expect(res.status).toBe(200);
    expect(rpcs[0]?.args).toMatchObject({ p_pipeline: FUNIL, p_owner: EU });
  });

  it("atendente NÃO recorta pelo atendente de outra pessoa: 403 sem tocar o banco", async () => {
    sessao("agent");
    const res = await chamar(`&owner_user_id=${OUTRO}`);
    expect(res.status).toBe(403);
    expect(rpcs).toHaveLength(0);
  });

  it("uuid inválido de funil ou de atendente é 422 sem tocar o banco", async () => {
    sessao("admin");
    const a = await chamar("&pipeline_id=nao-e-uuid");
    const b = await chamar("&owner_user_id=123");
    expect(a.status).toBe(422);
    expect(b.status).toBe(422);
    expect(rpcs).toHaveLength(0);
  });
});

describe("recorteNaQuery (a tela)", () => {
  it("vazio sem filtro, para a URL do relatório ficar a de antes", () => {
    expect(recorteNaQuery(null, null)).toBe("");
  });
  it("leva só o que foi escolhido", () => {
    expect(recorteNaQuery(FUNIL, null)).toBe(`&pipeline_id=${FUNIL}`);
    expect(recorteNaQuery(FUNIL, OUTRO)).toBe(`&pipeline_id=${FUNIL}&owner_user_id=${OUTRO}`);
  });
});
