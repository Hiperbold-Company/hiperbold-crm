/**
 * O preço do plano contratado, para o cartão "Plano atual" de Meu plano.
 *
 * Lê `billing_contracts` → `billing_plans` (o catálogo da D-227) da organização
 * e devolve o preço do ciclo contratado: mensal (por mês), semestral (por
 * semestre) ou anual (por ano). Ciclo sem preço no catálogo cai no mensal.
 * Nunca lança: qualquer falha ou ausência vira `null` (a tela não mostra nada)
 * e a falha deixa um `warn`.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import type { Logger } from "@/lib/agent-engine/obs/logger";

export type PeriodoDoPreco = "mes" | "semestre" | "ano";

export interface PrecoDoPlano {
  centavos: number;
  periodo: PeriodoDoPreco;
}

export interface LinhaDePreco {
  cycle: string | null;
  billing_plans: {
    price_monthly_cents: number | null;
    price_semiannual_cents: number | null;
    price_yearly_cents: number | null;
  } | null;
}

function positivo(v: unknown): v is number {
  return typeof v === "number" && Number.isFinite(v) && v > 0;
}

/** Pura: escolhe o preço do ciclo contratado, ou o mensal, ou `null`. */
export function precoDoCicloContratado(linha: LinhaDePreco | null): PrecoDoPlano | null {
  const plano = linha?.billing_plans;
  if (!linha || !plano) return null;
  if (linha.cycle === "semiannual" && positivo(plano.price_semiannual_cents)) {
    return { centavos: plano.price_semiannual_cents, periodo: "semestre" };
  }
  if (linha.cycle === "yearly" && positivo(plano.price_yearly_cents)) {
    return { centavos: plano.price_yearly_cents, periodo: "ano" };
  }
  if (positivo(plano.price_monthly_cents)) {
    return { centavos: plano.price_monthly_cents, periodo: "mes" };
  }
  return null;
}

export async function precoDoPlanoContratado(
  admin: SupabaseClient,
  organizationId: string,
  log?: Logger,
): Promise<PrecoDoPlano | null> {
  try {
    const { data, error } = await admin
      .from("billing_contracts")
      .select("cycle, billing_plans(price_monthly_cents, price_semiannual_cents, price_yearly_cents)")
      .eq("organization_id", organizationId)
      .maybeSingle();
    if (error) throw new Error(error.message);
    return precoDoCicloContratado(data as unknown as LinhaDePreco | null);
  } catch (err) {
    log?.warn("preço do plano contratado indisponível", {
      organization_id: organizationId,
      error: (err instanceof Error ? err.message : String(err)).slice(0, 300),
    });
    return null;
  }
}
