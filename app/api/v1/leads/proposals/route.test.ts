/**
 * GET /api/v1/leads/proposals — "aceitas no mês" (Fase 1e, B29).
 *
 * O banco falso APLICA os filtros: uma aprovação de outra empresa, uma recusa e uma
 * aprovação de mês passado existem e precisam ficar de fora da conta.
 */
import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { requireRole } from "@/lib/auth/require-role";
import { createClient } from "@/lib/supabase/server";

import { GET } from "./route";

vi.mock("@/lib/auth/require-role", () => ({ requireRole: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({ createClient: vi.fn() }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: vi.fn() }));
vi.mock("@/lib/audit", () => ({ isServiceRoleConfigured: () => false }));

const ORG = "22222222-2222-4222-8222-222222222222";
const OUTRA = "99999999-9999-4999-8999-999999999999";

type Atividade = { organization_id: string; type: string; performed_at: string };
let atividades: Atividade[];

beforeEach(() => {
  atividades = [];
  vi.mocked(requireRole).mockResolvedValue({
    ok: true,
    user: { id: "u", idioma: "pt-BR" },
    org: { orgId: ORG, role: "agent", timezone: "America/Sao_Paulo" },
  } as unknown as Awaited<ReturnType<typeof requireRole>>);
  vi.mocked(createClient).mockResolvedValue({
    from: (tabela: string) => {
      const filtros: Array<[string, string, unknown]> = [];
      let contagem = false;
      const chain = {
        select: (_c?: string, opts?: { head?: boolean }) => {
          contagem = Boolean(opts?.head);
          return chain;
        },
        eq: (c: string, v: unknown) => (filtros.push(["eq", c, v]), chain),
        in: (c: string, v: unknown) => (filtros.push(["in", c, v]), chain),
        not: () => chain,
        gte: (c: string, v: unknown) => (filtros.push(["gte", c, v]), chain),
        order: () => chain,
        limit: () => chain,
        then: (resolve: (r: unknown) => unknown) => {
          if (tabela !== "crm_lead_activities") return resolve({ data: [], error: null });
          const passa = (a: Record<string, unknown>) =>
            filtros.every(([op, c, v]) =>
              op === "eq" ? a[c] === v : op === "gte" ? String(a[c]) >= String(v) : (v as unknown[]).includes(a[c]),
            );
          const linhas = atividades.filter(passa);
          return resolve(contagem ? { count: linhas.length, error: null } : { data: [], error: null });
        },
      };
      return chain;
    },
  } as unknown as Awaited<ReturnType<typeof createClient>>);
});

afterEach(() => vi.useRealTimers());

async function pedir() {
  const res = await GET(new NextRequest("http://localhost/api/v1/leads/proposals"));
  return res.json();
}

describe("approved_this_month", () => {
  it("conta só aprovações desta empresa neste mês (fuso dela)", async () => {
    vi.useFakeTimers();
    // 01/12 01:30 UTC = 30/11 22:30 em São Paulo: o mês ainda é novembro.
    vi.setSystemTime(new Date("2026-12-01T01:30:00Z"));
    atividades = [
      { organization_id: ORG, type: "next_action_approved", performed_at: "2026-11-30T12:00:00Z" },
      { organization_id: ORG, type: "next_action_approved", performed_at: "2026-11-01T03:00:00Z" }, // 1º instante do mês local
      { organization_id: ORG, type: "next_action_approved", performed_at: "2026-11-01T02:59:00Z" }, // outubro local
      { organization_id: ORG, type: "next_action_dismissed", performed_at: "2026-11-30T12:00:00Z" },
      { organization_id: OUTRA, type: "next_action_approved", performed_at: "2026-11-30T12:00:00Z" },
    ];
    const corpo = await pedir();
    expect(corpo.data.approved_this_month).toBe(2);
  });

  it("sem aprovação nenhuma é zero, não nulo", async () => {
    const corpo = await pedir();
    expect(corpo.data.approved_this_month).toBe(0);
  });
});
