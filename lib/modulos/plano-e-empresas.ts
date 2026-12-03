/**
 * Colunas "Plano mínimo" e "Empresas" da tela Plataforma › Módulos (redesign). Só LEITURA.
 *
 * Plano mínimo: um módulo só tem plano exigido se estiver em `RECURSO_DO_PLANO_DO_MODULO`, que o
 * liga a um recurso que o plano já decide (`CHAVE_DO_RECURSO`, em `lib/billing/planos/limites.ts`).
 * Hoje nenhum módulo do catálogo (honorários, comandas) é travado por plano, então o mapa está
 * vazio e a tela diz "Todos os planos". O nome do plano, quando houver, vem do mesmo cálculo do
 * cartão de Configurações › Recursos (`planoMaisBaratoQueInclui`): nunca texto fixo.
 *
 * Empresas: módulo de tabela é instalado NA INSTÂNCIA (ADR-0002, D3) e vale para todas as
 * organizações dela. Ativo = todas as organizações ativas; instalado e desligado/suspenso ou
 * ainda não instalado = 0. Uma consulta de contagem só, sem N+1.
 *
 * Nunca lança: leitura que falha vira `null` ("—" na tela) + `logger.warn`.
 */
import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";

import type { RecursoDoPlano } from "@/lib/billing/planos/limites";
import { logger } from "@/lib/logger";
import { STATUS_OPERANTE } from "@/lib/organizacao/operante";
import { planoMaisBaratoQueInclui } from "@/lib/recursos-opcionais/plano-exigido";

/** Slug do módulo -> recurso do plano que o trava. Vazio de propósito: ver o cabeçalho. */
export const RECURSO_DO_PLANO_DO_MODULO: Readonly<Record<string, RecursoDoPlano>> = {};

export interface ColunasDosModulos {
  /** Organizações ativas da instalação; `null` se a leitura falhou. */
  organizacoesAtivas: number | null;
  /** Slug -> nome do plano mais barato que inclui o módulo; ausente = todos os planos. */
  planoMinimo: Record<string, string>;
}

export async function colunasDosModulos(
  admin: SupabaseClient,
  slugs: readonly string[],
  mapa: Readonly<Record<string, RecursoDoPlano>> = RECURSO_DO_PLANO_DO_MODULO,
): Promise<ColunasDosModulos> {
  const resultado: ColunasDosModulos = { organizacoesAtivas: null, planoMinimo: {} };

  try {
    const { count, error } = await admin
      .from("organizations")
      .select("id", { count: "exact", head: true })
      .eq("status", STATUS_OPERANTE);
    if (error) throw new Error(error.message);
    resultado.organizacoesAtivas = count ?? 0;
  } catch (err) {
    logger.warn("[modulos] contagem de empresas ilegível", {
      erro: (err instanceof Error ? err.message : String(err)).slice(0, 200),
    });
  }

  const comPlano = slugs.filter((s) => mapa[s]);
  if (comPlano.length === 0) return resultado;
  try {
    const { data, error } = await admin
      .from("billing_plans")
      .select("name, price_monthly_cents, limits")
      .eq("active", true)
      .eq("for_sale", true);
    if (error) throw new Error(error.message);
    const planos = (data ?? []) as Parameters<typeof planoMaisBaratoQueInclui>[0];
    for (const slug of comPlano) {
      const nome = planoMaisBaratoQueInclui(planos, mapa[slug]!);
      if (nome) resultado.planoMinimo[slug] = nome;
    }
  } catch (err) {
    logger.warn("[modulos] catálogo de planos ilegível, sem plano mínimo", {
      erro: (err instanceof Error ? err.message : String(err)).slice(0, 200),
    });
  }
  return resultado;
}
