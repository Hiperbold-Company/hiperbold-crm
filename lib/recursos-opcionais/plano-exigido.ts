/**
 * "Plano exigido" na tela Recursos opcionais (item C14, redesign).
 *
 * Só EXIBIÇÃO: as três funções que já dependem de plano (API com chave, MCP,
 * automação por comentário do Instagram) ganham um selo que diz se o plano da
 * empresa as inclui e, se não, qual o plano mais barato que inclui. Nenhuma
 * chave nova de ligar: os gates continuam onde estão (`lib/api/plano-da-api.ts`,
 * `lib/mcp/plano-do-mcp.ts`, `lib/automacoes/comentario-no-plano.ts`).
 *
 * O plano citado é CALCULADO do catálogo `billing_plans` (ativo e à venda, o
 * mais barato cujo limite da chave não é 0), nunca texto fixo. Plano fora de
 * venda (o Ilimitado, preço 0) não é oferta e fica de fora da conta.
 *
 * Nunca lança: erro de leitura deixa o selo `null` + `logger.warn`, e a tela
 * não mostra selo.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import type { Logger } from "@/lib/agent-engine/obs/logger";
import { recursoIncluidoNosLimites, type ChaveDeLimite, type RecursoDoPlano } from "@/lib/billing/planos/limites";

export interface RecursoDoPlanoNaTela {
  recurso: RecursoDoPlano;
  /** Chave em português do dicionário. */
  nome: string;
  oQueFaz: string;
}

export const RECURSOS_DO_PLANO: readonly RecursoDoPlanoNaTela[] = [
  {
    recurso: "api",
    nome: "API com chave de acesso",
    oQueFaz: "Sistemas de fora leem e gravam no CRM por chave de acesso.",
  },
  {
    recurso: "mcp",
    nome: "Acesso ao CRM pelo MCP",
    oQueFaz: "Assistentes de IA, como o Claude, consultam e operam o CRM pelo protocolo MCP.",
  },
  {
    recurso: "comentario_instagram",
    nome: "Automação por comentário do Instagram",
    oQueFaz: "Um comentário num post ou reel do Instagram dispara a resposta e o Direct automático.",
  },
];

export type SeloDoPlano = { tipo: "incluido" } | { tipo: "disponivel_no_plano"; plano: string };

type LimitesParciais = Partial<Record<ChaveDeLimite, number | null>>;

interface PlanoDoCatalogo {
  name: string;
  price_monthly_cents: number;
  limits: unknown;
}

/** O plano mais barato que inclui o recurso (0 exclui; null e positivo incluem), ou `null` se nenhum inclui. */
export function planoMaisBaratoQueInclui(planos: readonly PlanoDoCatalogo[], recurso: RecursoDoPlano): string | null {
  const candidatos = planos
    .filter((p) => p.limits && typeof p.limits === "object" && !Array.isArray(p.limits))
    .filter((p) => recursoIncluidoNosLimites(p.limits as LimitesParciais, recurso))
    .sort((a, b) => a.price_monthly_cents - b.price_monthly_cents);
  return candidatos[0]?.name ?? null;
}

/**
 * Selo de cada recurso. `null` = sem selo (leitura falhou, ou nenhum plano à
 * venda inclui). `limitesDaEmpresa` vem de `planoDaOrganizacao`; com
 * `leituraDoPlanoFalhou` nada é afirmado. Nunca lança.
 */
export async function selosDoPlanoExigido(
  admin: SupabaseClient,
  limitesDaEmpresa: LimitesParciais,
  leituraDoPlanoFalhou: boolean,
  log?: Logger,
): Promise<Record<RecursoDoPlano, SeloDoPlano | null>> {
  const resultado: Record<RecursoDoPlano, SeloDoPlano | null> = { api: null, mcp: null, comentario_instagram: null };
  if (leituraDoPlanoFalhou) {
    log?.warn("plano exigido: leitura do plano da empresa falhou, sem selo");
    return resultado;
  }
  const faltam = RECURSOS_DO_PLANO.filter((r) => {
    if (recursoIncluidoNosLimites(limitesDaEmpresa, r.recurso)) {
      resultado[r.recurso] = { tipo: "incluido" };
      return false;
    }
    return true;
  });
  if (faltam.length === 0) return resultado;

  try {
    const { data, error } = await admin
      .from("billing_plans")
      .select("name, price_monthly_cents, limits")
      .eq("active", true)
      .eq("for_sale", true);
    if (error) throw new Error(error.message);
    const planos = (data ?? []) as PlanoDoCatalogo[];
    for (const r of faltam) {
      const plano = planoMaisBaratoQueInclui(planos, r.recurso);
      resultado[r.recurso] = plano ? { tipo: "disponivel_no_plano", plano } : null;
    }
  } catch (err) {
    log?.warn("plano exigido: catálogo de planos ilegível, sem selo", {
      erro: (err instanceof Error ? err.message : String(err)).slice(0, 200),
    });
  }
  return resultado;
}
