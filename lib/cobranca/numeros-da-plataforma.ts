/**
 * Os três números do topo de /admin/cobranca com o novo visual: receita do mês,
 * inadimplência e cancelamentos no mês, da assinatura Hiperbold (módulo `billing_*`,
 * sempre em BRL). A conta toda mora no banco (`fn_cobranca_numeros_da_plataforma`):
 * nada de somar linhas em TypeScript. Número acessório: qualquer falha vira `null`
 * (a tela mostra "—") e um `logger.warn`; a página nunca cai por causa daqui.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";

import { FUSO_PADRAO } from "@/lib/cobranca/fuso";
import { logger } from "@/lib/logger";
import { formatCents } from "@/lib/money";
import { inicioDoMesNoFuso } from "@/lib/tempo/inicio-do-periodo";

const DIA_MS = 86_400_000;

const NumerosSchema = z.object({
  moeda: z.string().min(1),
  recebido_cents: z.coerce.number().int(),
  estornado_cents: z.coerce.number().int(),
  receita_cents: z.coerce.number().int(),
  inadimplencia_qtd: z.coerce.number().int().nonnegative(),
  inadimplencia_cents: z.coerce.number().int().nonnegative(),
  cancelamentos_qtd: z.coerce.number().int().nonnegative(),
});

export interface NumerosDaPlataforma {
  moeda: string;
  receitaCents: number;
  inadimplenciaQtd: number;
  inadimplenciaCents: number;
  cancelamentosQtd: number;
}

/** Os KPIs como a faixa do v49 os desenha; sem leitura, os três viram "—". */
export function kpisDosNumeros(n: NumerosDaPlataforma | null, t: (texto: string) => string): Array<{ rotulo: string; valor: string }> {
  const dinheiro = (cents: number, moeda: string) => formatCents(cents, moeda);
  return [
    { rotulo: t("Receita do mês (Hiperbold)"), valor: n ? dinheiro(n.receitaCents, n.moeda) : "—" },
    {
      rotulo: t("Inadimplência (Hiperbold)"),
      valor: n ? `${dinheiro(n.inadimplenciaCents, n.moeda)} (${n.inadimplenciaQtd})` : "—",
    },
    { rotulo: t("Cancelamentos no mês (Hiperbold)"), valor: n ? String(n.cancelamentosQtd) : "—" },
  ];
}

/** [início do mês corrente, início do mês seguinte), no fuso padrão da instalação. */
export function janelaDoMes(agora: Date): { inicio: Date; fim: Date } {
  const inicio = inicioDoMesNoFuso(agora, FUSO_PADRAO);
  // 32 dias depois do dia 1 cai sempre no mês seguinte, qualquer que seja o tamanho do mês.
  const fim = inicioDoMesNoFuso(new Date(inicio.getTime() + 32 * DIA_MS), FUSO_PADRAO);
  return { inicio, fim };
}

export async function lerNumerosDaPlataforma(admin: SupabaseClient, agora: Date): Promise<NumerosDaPlataforma | null> {
  try {
    const { inicio, fim } = janelaDoMes(agora);
    const { data, error } = await admin.rpc("fn_cobranca_numeros_da_plataforma", {
      p_inicio: inicio.toISOString(),
      p_fim: fim.toISOString(),
    });
    if (error) {
      logger.warn("cobranca.numeros_da_plataforma_falhou", { codigo: error.code ?? null });
      return null;
    }
    const lido = NumerosSchema.safeParse(data);
    if (!lido.success) {
      logger.warn("cobranca.numeros_da_plataforma_ilegiveis");
      return null;
    }
    const n = lido.data;
    return {
      moeda: n.moeda,
      receitaCents: n.receita_cents,
      inadimplenciaQtd: n.inadimplencia_qtd,
      inadimplenciaCents: n.inadimplencia_cents,
      cancelamentosQtd: n.cancelamentos_qtd,
    };
  } catch (e) {
    logger.warn("cobranca.numeros_da_plataforma_excecao", { erro: e instanceof Error ? e.name : "desconhecido" });
    return null;
  }
}
