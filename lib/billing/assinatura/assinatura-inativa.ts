/**
 * A assinatura da organização está SUSPENSA ou ATRASADA, com a cobrança valendo? Lida uma vez no
 * layout de /app e servida a duas peças: a suspensa ganha o modal de bloqueio
 * (`components/app/AssinaturaInativaModal.tsx`); a atrasada, só a faixa do topo, sem bloquear
 * (`components/app/PagamentoAtrasadoBanner.tsx`). Decisão do dono do produto, 18/12/2026.
 *
 * ─── O que o modal é, e o que ele não é ─────────────────────────────────────
 *
 * Camada VISÍVEL. O bloqueio de uso (IA, automação, campanha, follow-up) continua sendo o modo
 * leitura do banco (`fn_billing_modo_leitura`), que não depende desta leitura nem da tela. O modal
 * existe para a pessoa saber por que o CRM parou e onde regularizar.
 *
 * ─── Quem entra ─────────────────────────────────────────────────────────────
 *
 * Só com `billing_settings.modo = 'bloquear'` (em `avisar` ou `desligado` a instalação não cobra).
 *  - `suspensa`: com o bloqueio já vencido (`bloqueio_a_partir_de <= now()`), a mesma condição de
 *    `fn_billing_modo_leitura`. Uma suspensa em carência dada pela plataforma não é trancada.
 *    A suspensa que NUNCA assinou (sem período e sem ciclo) fica de fora: ela é da guarda do
 *    sem-plano (`sem-plano.ts`), e "falta de pagamento" seria falso para ela.
 *  - `atrasada`: pelo estado, dentro da tolerância do plano inclusive. Só avisa (a faixa): o banco
 *    também não a põe em modo leitura nesse intervalo.
 *  - `ativa` acima do limite, `avaliacao`, `cancelada`: nunca.
 *
 * ─── Fail-open ──────────────────────────────────────────────────────────────
 *
 * Mesma doutrina de `sem-plano.ts` e `modo-leitura.ts`: leitura que falha NÃO prende ninguém fora
 * do produto (devolve `null`) e grita `alarme_planos_leitura`. Nunca lança.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import { logger } from "@/lib/logger";
import { modoDeBillingCacheado } from "@/lib/billing/planos/modo-cacheado";

export type MotivoDaAssinaturaInativa = "suspensa" | "atrasada";

export interface ContratoParaAssinaturaInativa {
  status: string;
  cycle: string | null;
  currentPeriodEnd: string | null;
  bloqueioAPartirDe: string | null;
}

/** A decisão, sem banco. `agora` é parâmetro para o teste. */
export function motivoDaAssinaturaInativa(
  modo: string | null | undefined,
  contrato: ContratoParaAssinaturaInativa | null | undefined,
  agora: Date = new Date(),
): MotivoDaAssinaturaInativa | null {
  if (modo !== "bloquear" || !contrato) return null;
  if (contrato.status === "atrasada") return "atrasada";
  if (contrato.status !== "suspensa") return null;
  // A suspensa que nunca assinou: a mesma régua de `contratoSemPlano` (sem período e sem ciclo).
  if (!contrato.currentPeriodEnd && !contrato.cycle) return null;
  const bloqueio = contrato.bloqueioAPartirDe ? new Date(contrato.bloqueioAPartirDe).getTime() : Number.NaN;
  return Number.isFinite(bloqueio) && bloqueio <= agora.getTime() ? "suspensa" : null;
}

/** Lê o modo (cache de 60s) e, só no `bloquear`, o contrato. Nunca lança. */
export async function lerAssinaturaInativa(
  admin: SupabaseClient,
  organizationId: string,
): Promise<MotivoDaAssinaturaInativa | null> {
  try {
    const { modo, error: erroModo } = await modoDeBillingCacheado(admin);
    if (erroModo) throw new Error(`ler billing_settings: ${erroModo}`);
    if (modo !== "bloquear") return null;

    const { data, error } = await admin
      .from("billing_contracts")
      .select("status, cycle, current_period_end, bloqueio_a_partir_de")
      .eq("organization_id", organizationId)
      .maybeSingle();
    if (error) throw new Error(`ler billing_contracts: ${error.message}`);

    const linha = data as {
      status: string;
      cycle: string | null;
      current_period_end: string | null;
      bloqueio_a_partir_de: string | null;
    } | null;
    if (!linha) return null;
    return motivoDaAssinaturaInativa(modo, {
      status: linha.status,
      cycle: linha.cycle,
      currentPeriodEnd: linha.current_period_end,
      bloqueioAPartirDe: linha.bloqueio_a_partir_de,
    });
  } catch (err) {
    logger.error("alarme_planos_leitura", {
      organization_id: organizationId,
      etapa: "assinatura_inativa",
      error: (err instanceof Error ? err.message : String(err)).slice(0, 300),
    });
    return null;
  }
}
