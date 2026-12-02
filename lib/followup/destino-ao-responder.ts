/**
 * A etapa de destino de «Mover ao responder» (`move_to_stage_on_reply`) é conferida em TRÊS pontos —
 * a tela (não oferece), a publicação (recusa 422) e a execução (recusa e registra na trilha) —, e a
 * regra é esta, uma só: o destino precisa existir, ser do MESMO funil da etapa que armou o fluxo e
 * não ser arquivado, de ganho nem de perda. Mover para ganho/perda é encerrar o negócio, que esta
 * opção não promete (perda ainda exigiria motivo).
 */
import type { SupabaseClient } from "@supabase/supabase-js";

export type EtapaDoDestino = {
  id: string;
  name?: string | null;
  pipeline_id: string | null;
  is_archived?: boolean | null;
  is_won?: boolean | null;
  is_lost?: boolean | null;
};

export type MotivoDaRecusaDoDestino =
  | "inexistente"
  | "arquivada"
  | "de_ganho"
  | "de_perda"
  | "de_outro_funil";

export const MENSAGENS_DO_DESTINO_AO_RESPONDER: Record<MotivoDaRecusaDoDestino, string> = {
  inexistente: "A etapa escolhida para mover ao responder não existe mais — escolha outra.",
  arquivada: "A etapa escolhida para mover ao responder está arquivada — escolha uma etapa ativa.",
  de_ganho: "Mover ao responder não leva o negócio para uma etapa de ganho — escolha uma etapa em andamento.",
  de_perda: "Mover ao responder não leva o negócio para uma etapa de perda — escolha uma etapa em andamento.",
  de_outro_funil: "A etapa para mover ao responder precisa ser do mesmo funil da etapa do gatilho.",
};

/** Puro: `null` = destino válido. `pipelineDaOrigem` é o funil da etapa que armou o fluxo. */
export function recusaDoDestinoAoResponder(
  destino: EtapaDoDestino | null | undefined,
  pipelineDaOrigem: string | null | undefined,
): MotivoDaRecusaDoDestino | null {
  if (!destino) return "inexistente";
  if (!pipelineDaOrigem || destino.pipeline_id !== pipelineDaOrigem) return "de_outro_funil";
  if (destino.is_archived) return "arquivada";
  if (destino.is_won) return "de_ganho";
  if (destino.is_lost) return "de_perda";
  return null;
}

/** Lê a etapa de destino SEMPRE com a organização (o cliente é service role). */
export async function lerDestinoDoMoverAoResponder(
  admin: SupabaseClient,
  organizationId: string,
  destinoId: string,
): Promise<{ etapa: EtapaDoDestino | null } | { erro: unknown }> {
  const { data, error } = await admin
    .from("crm_stages")
    .select("id, name, pipeline_id, is_archived, is_won, is_lost")
    .eq("organization_id", organizationId)
    .eq("id", destinoId)
    .maybeSingle();
  if (error) return { erro: error };
  return { etapa: (data as EtapaDoDestino | null) ?? null };
}
