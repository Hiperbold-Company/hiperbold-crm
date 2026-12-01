/**
 * Lista de lançamentos do Faturamento no recorte de funil/atendente (Leva 2, A8).
 * Roda o Route Handler REAL; sessão e Supabase são dublês. Sem filtro, a lista
 * segue a consulta de sempre (sem RPC); com filtro, quem monta é a RPC do banco.
 */
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { requireRole } from "@/lib/auth/require-role";
import { createClient } from "@/lib/supabase/server";

vi.mock("@/lib/auth/require-role", () => ({ requireRole: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({ createClient: vi.fn() }));

import { GET } from "@/app/api/v1/financeiro/lancamentos/route";

const ORG = "f2a80000-0000-4000-8000-000000000011";
const EU = "f2a80000-0000-4000-8000-0000000000c1";
const OUTRO = "f2a80000-0000-4000-8000-0000000000c2";
const FUNIL = "f2a80000-0000-4000-8000-0000000000d1";

let rpcs: Array<{ fn: string; args: Record<string, unknown> }>;
let tabelas: string[];

const sessao = (role: string) =>
  vi.mocked(requireRole).mockResolvedValue({
    ok: true,
    org: { orgId: ORG, role },
    user: { id: EU, idioma: "pt-BR" },
  } as never);

const chamar = (q = "") =>
  GET(new NextRequest(`http://x/api/v1/financeiro/lancamentos?de=2026-11-01&ate=2026-11-30${q}`));

beforeEach(() => {
  rpcs = [];
  tabelas = [];
  vi.mocked(requireRole).mockReset();
  vi.mocked(createClient).mockReset();
  vi.mocked(createClient).mockResolvedValue({
    rpc: async (fn: string, args: Record<string, unknown>) => {
      rpcs.push({ fn, args });
      return { data: [{ id: "l1" }], error: null };
    },
    from: (t: string) => {
      tabelas.push(t);
      const q: Record<string, unknown> = {};
      for (const m of ["select", "order", "limit", "gte", "lte", "eq"]) q[m] = () => q;
      q.then = (ok: (v: unknown) => unknown) => Promise.resolve({ data: [], error: null }).then(ok);
      return q;
    },
  } as never);
});

describe("GET /api/v1/financeiro/lancamentos com recorte", () => {
  it("sem filtro, lê a tabela como sempre e não chama a RPC do recorte", async () => {
    sessao("manager");
    const res = await chamar();
    expect(res.status).toBe(200);
    expect(tabelas).toEqual(["financial_entries"]);
    expect(rpcs).toHaveLength(0);
  });

  it("com funil e atendente, a lista vem da RPC do recorte com a org da sessão", async () => {
    sessao("manager");
    const res = await chamar(`&pipeline_id=${FUNIL}&owner_user_id=${OUTRO}&status=paid`);
    expect(res.status).toBe(200);
    expect(tabelas).toHaveLength(0);
    expect(rpcs[0]).toMatchObject({
      fn: "fn_lancamentos_do_recorte",
      args: {
        p_org: ORG,
        p_de: "2026-11-01",
        p_ate: "2026-11-30",
        p_status: "paid",
        p_pipeline: FUNIL,
        p_owner: OUTRO,
      },
    });
  });

  it("agent não lista o recorte de outra pessoa (403), mas pode o próprio", async () => {
    sessao("agent");
    expect((await chamar(`&owner_user_id=${OUTRO}`)).status).toBe(403);
    expect(rpcs).toHaveLength(0);
    expect((await chamar(`&owner_user_id=${EU}`)).status).toBe(200);
    expect(rpcs[0]?.args.p_owner).toBe(EU);
  });

  it("uuid inválido é 422", async () => {
    sessao("admin");
    expect((await chamar("&pipeline_id=xx")).status).toBe(422);
    expect(rpcs).toHaveLength(0);
  });
});
