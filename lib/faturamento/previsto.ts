/**
 * O "Previsto" do Faturamento: a soma, dos negócios ABERTOS, do valor ×
 * a chance de ganho da etapa (`crm_stages.win_probability`).
 *
 * ⚠️ NÃO HÁ CONTA NOVA AQUI. A regra é `previsao()` de `lib/leads/previsao.ts` —
 * a mesma da aba Previsão de Métricas e de `GET /api/v1/pipelines/[id]/forecast`
 * —, só que sobre TODOS os funis vivos da organização. Etapa sem probabilidade
 * não pesa e não some: vai para `sem_probabilidade`, nunca para 0. Moeda
 * diferente não soma: um balde por moeda.
 *
 * O cliente é o de SESSÃO (o chamador passa): com `visibility_mode = "own"` a RLS
 * devolve só os negócios de quem pergunta, e é isso que faz o previsto de um
 * atendente ser o DELE. A organização vem de fonte confiável, nunca do corpo.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import {
  previsao,
  type Balde,
  type EtapaDaPrevisao,
  type LeadDaPrevisao,
} from "@/lib/leads/previsao";

/** O PostgREST corta em 1000 linhas sem avisar: lemos em páginas até acabar. */
const PAGINA = 1000;
/** Teto de segurança: 50 mil negócios abertos. Acima disso o número seria parcial, e dizemos que é. */
const MAX_PAGINAS = 50;

export interface PrevistoDoFaturamento {
  /** Um balde por moeda: `ponderado_cents` é o previsto. */
  totais: Balde[];
  /** Negócios abertos em etapa sem probabilidade — fora do previsto, com o valor real. */
  sem_probabilidade: Balde[];
  /** `true` quando o teto de leitura foi atingido e o número é parcial. */
  parcial: boolean;
}

export async function carregarPrevistoDaOrganizacao(
  supabase: SupabaseClient,
  organizationId: string,
  recorte: { pipelineId: string | null; ownerUserId: string | null } = {
    pipelineId: null,
    ownerUserId: null,
  },
): Promise<PrevistoDoFaturamento> {
  // Funil arquivado não entra: o negócio dele não está mais no jogo.
  const funisRes = await supabase
    .from("crm_pipelines")
    .select("id")
    .eq("organization_id", organizationId)
    .eq("is_archived", false);
  if (funisRes.error) throw new Error(funisRes.error.message);
  const funisVivos = new Set(((funisRes.data ?? []) as Array<{ id: string }>).map((f) => f.id));

  const etapasRes = await supabase
    .from("crm_stages")
    .select("id, name, is_won, is_lost, win_probability")
    .eq("organization_id", organizationId)
    .eq("is_archived", false);
  if (etapasRes.error) throw new Error(etapasRes.error.message);

  const leads: LeadDaPrevisao[] = [];
  let parcial = false;
  for (let pagina = 0; ; pagina++) {
    if (pagina >= MAX_PAGINAS) {
      parcial = true;
      break;
    }
    // Recorte da tela (funil e responsável do negócio): o negócio É o que o previsto soma.
    let consulta = supabase
      .from("crm_leads")
      .select("id, pipeline_id, stage_id, status, value_cents, valor_pelas_vendas, currency, expected_close_date")
      .eq("organization_id", organizationId)
      .eq("status", "open");
    if (recorte.pipelineId) consulta = consulta.eq("pipeline_id", recorte.pipelineId);
    if (recorte.ownerUserId) consulta = consulta.eq("owner_user_id", recorte.ownerUserId);
    const res = await consulta
      .order("id", { ascending: true })
      .range(pagina * PAGINA, pagina * PAGINA + PAGINA - 1);
    if (res.error) throw new Error(res.error.message);
    const linhas = (res.data ?? []) as unknown as Array<LeadDaPrevisao & { pipeline_id: string }>;
    leads.push(...linhas.filter((l) => funisVivos.has(l.pipeline_id)));
    if (linhas.length < PAGINA) break;
  }

  const etapas = (etapasRes.data ?? []) as unknown as EtapaDaPrevisao[];
  const p = previsao(leads, etapas, { fonte: "etapa" });
  return { totais: p.totais, sem_probabilidade: p.sem_probabilidade, parcial };
}
