/**
 * DÓLAR SÓ PARA O DONO DA PLATAFORMA (decisão do dono, 09/12/2026; auditoria M1/P3).
 *
 * O cliente vê só tokens. As rotas da organização não leem custo pelo cliente da sessão (a coluna
 * nem é legível por `authenticated` desde a migration 1250) e não devolvem dólar nem preço de
 * modelo a quem não é administrador da plataforma.
 */
import { readFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

import { podeVerCusto, semPrecoDoModelo } from "@/lib/ai/custo-visivel";
import { semCustoDoUso, type UsagePayload } from "@/lib/ai/usage/aggregate";

const RAIZ = path.resolve(__dirname, "../..");
const ler = (f: string) => readFileSync(path.join(RAIZ, f), "utf8");

describe("quem vê dólar", () => {
  it("só o administrador da plataforma, fora de sessão de suporte", () => {
    expect(podeVerCusto({ is_platform_admin: true, support: null })).toBe(true);
    expect(podeVerCusto({ is_platform_admin: true, support: { status: "active" } })).toBe(false);
    expect(podeVerCusto({ is_platform_admin: false })).toBe(false);
    expect(podeVerCusto(null)).toBe(false);
  });

  it("o modelo do catálogo perde o preço por milhão, e só ele", () => {
    const m = { model_id: "x", display_name: "X", input_price_per_million_cents: 100, output_price_per_million_cents: 500 };
    expect(semPrecoDoModelo(m)).toEqual({ model_id: "x", display_name: "X" });
  });

  it("o uso de IA perde custo total, custo por turno e a série de custo", () => {
    const serie = [{ day: "2026-12-01", value: 1 }];
    const p = {
      range: { from: "a", to: "b" },
      totals: { cost_cents: 9, avg_cost_per_turn_cents: 1, total_tokens: 10, invocations: 1, input_tokens: 5, cache_read_tokens: 0, cache_hit_rate: 0, agent_turns: 1, p50_latency_ms: 1, p95_latency_ms: 1, handoff_rate: 0 },
      series: { cost_cents: serie, total_tokens: serie, p50_latency_ms: serie, p95_latency_ms: serie, handoff_rate: serie },
      by_kind: {},
    } satisfies UsagePayload;
    expect(JSON.stringify(semCustoDoUso(p))).not.toMatch(/cost/);
    expect(semCustoDoUso(p).totals.total_tokens).toBe(10);
  });
});

describe("rotas da organização não leem custo pelo cliente da sessão", () => {
  it.each([
    "app/api/v1/ai/runs/route.ts",
    "app/api/v1/ai/agents/[id]/runs/route.ts",
    "app/api/v1/ai/evolution/route.ts",
    "app/api/v1/ai/jev/route.ts",
  ])("%s não pede cost_cents em select", (arquivo) => {
    const selects = ler(arquivo).match(/\.select\(\s*["'`][^"'`]*["'`]/g) ?? [];
    const constantes = ler(arquivo).match(/=\s*\n?\s*"[^"]*latency_ms[^"]*"/g) ?? [];
    for (const s of [...selects, ...constantes]) expect(s).not.toMatch(/cost_cents|custo_estimado_cents/);
  });

  it.each([
    ["app/api/v1/ai/providers/[provider]/models/route.ts"],
    ["app/api/v1/ai/providers/route.ts"],
    ["app/api/v1/ai/routing-results/route.ts"],
    ["app/api/v1/ai/usage/route.ts"],
  ])("%s decide o dólar por podeVerCusto", (arquivo) => {
    expect(ler(arquivo)).toContain("podeVerCusto(authz.user)");
  });
});

describe("o banco tira o SELECT das colunas de custo de authenticated (migration 1250)", () => {
  it.each(["supabase/migrations/20261209200000_1250_dolar_fora_do_postgrest.sql", "supabase/baseline.sql"])("%s", (arquivo) => {
    const s = ler(arquivo);
    const i = s.lastIndexOf("dólar fora do alcance da organização no PostgREST (migration 1250");
    expect(i).toBeGreaterThan(-1);
    const bloco = s.slice(i, s.indexOf("end\n$$;", i));
    expect(bloco).toContain("revoke select on table public.%I from anon, authenticated");
    expect(bloco).toContain("array['cost_cents', 'custo_estimado_cents']");
    expect(bloco).toContain("array['cost_cents_conhecido']");
    if (arquivo.endsWith("baseline.sql")) {
      expect(i).toBeLessThan(s.indexOf("-- ---- VARREDURA anon: função nova nasce exposta"));
    }
  });
});
