import type { SupabaseClient } from "@supabase/supabase-js";

import { logger } from "@/lib/logger";
import { instanteDe, partesNoFuso } from "@/lib/agenda/fuso";
import { fusoUtilizavel } from "@/lib/tempo/fusos";
import { inicioDoMesNoFuso } from "@/lib/tempo/inicio-do-periodo";

/**
 * NEGÓCIOS CRIADOS POR AUTOMAÇÃO (v49, B38/B39).
 *
 * A fonte é a trilha da execução: o bloco "Criar negócio" grava, no evento `effect_done` do passo,
 * `payload.detalhes[] = { tipo: "create_deal", resultado: "criado", lead_id }` (ver
 * `lib/automacoes/efeitos/index.ts`). `resultado` distingue `criado` de `ja_existia` e `movido`,
 * que NÃO são negócio novo. O evento é imutável (sem UPDATE/DELETE para os papéis do PostgREST) e
 * a execução aponta a automação por `followup_enrollments.pointer_id`. Agregação: migration 1041.
 *
 * A contagem é feita no banco, numa RPC agregada (`security invoker`: a RLS limita à organização):
 * nunca se somam linhas em TypeScript (teto de 1000 do PostgREST).
 */
export interface NegociosCriados {
  /** `null` = a contagem falhou (a tela mostra "—"). */
  noMes: number | null;
  /** `null` = a contagem do mês anterior falhou. */
  noMesAnterior: number | null;
}

/** O primeiro instante do mês anterior, no fuso da organização. */
export function inicioDoMesAnteriorNoFuso(agora: Date, fuso: string | null | undefined): Date {
  const tz = fusoUtilizavel(fuso);
  const p = partesNoFuso(agora, tz);
  const anterior = p.mes === 1 ? { ano: p.ano - 1, mes: 12 } : { ano: p.ano, mes: p.mes - 1 };
  return instanteDe({ ano: anterior.ano, mes: anterior.mes, dia: 1 }, tz);
}

/**
 * Variação em % do mês contra o anterior, arredondada. Sem base (mês anterior vazio ou sem
 * contagem) não há variação: devolve `null` e a tela não mostra nada.
 */
export function variacaoPercentual(atual: number | null, anterior: number | null): number | null {
  if (atual === null || anterior === null || anterior <= 0) return null;
  return Math.round(((atual - anterior) / anterior) * 100);
}

/**
 * Por automação (`pointer_id`), os negócios criados no mês corrente e no anterior (fuso da
 * organização), numa chamada só à RPC `fn_negocios_criados_por_automacao` (migration 1041).
 * Automação que a RPC não devolve não criou negócio nas duas janelas: conta 0.
 *
 * Nunca lança: falha vira `null` em todas as automações (a tela mostra "—"), com `logger.warn`.
 */
export async function negociosCriadosPorAutomacao(
  db: SupabaseClient,
  org: string,
  pointerIds: string[],
  fuso: string | null | undefined,
  agora: Date = new Date(),
): Promise<Record<string, NegociosCriados>> {
  const indisponivel = () => Object.fromEntries(pointerIds.map((id) => [id, { noMes: null, noMesAnterior: null }]));
  if (pointerIds.length === 0) return {};
  try {
    const { data, error } = await db.rpc("fn_negocios_criados_por_automacao", {
      p_org: org,
      p_inicio_mes: inicioDoMesNoFuso(agora, fuso).toISOString(),
      p_inicio_mes_anterior: inicioDoMesAnteriorNoFuso(agora, fuso).toISOString(),
    });
    if (error) {
      logger.warn("automacoes: contagem de negocios criados falhou", { codigo: error.code ?? "desconhecido" });
      return indisponivel();
    }
    const porAutomacao = new Map<string, NegociosCriados>();
    for (const l of (data ?? []) as Array<{ pointer_id: string; mes: number | string; mes_anterior: number | string }>) {
      porAutomacao.set(l.pointer_id, { noMes: Number(l.mes), noMesAnterior: Number(l.mes_anterior) });
    }
    return Object.fromEntries(pointerIds.map((id) => [id, porAutomacao.get(id) ?? { noMes: 0, noMesAnterior: 0 }]));
  } catch (err) {
    logger.warn("automacoes: negocios criados indisponiveis", { erro: err instanceof Error ? err.name : "desconhecido" });
    return indisponivel();
  }
}
