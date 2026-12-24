/**
 * QUAIS ATIVIDADES MUDAM UM NEGÓCIO DE ETAPA: a leitura única de quem mede funil.
 *
 * O arrasto, o lote e a IA que move o card gravam `stage_changed`. O fecho
 * (`lib/leads/encerramento.ts`: botões Ganhar e Perder, agente de IA, automação)
 * também leva o negócio à etapa de ganho ou de perda, mas grava só
 * `demand_closed`, com `desfecho` `won`/`lost`, `from_stage_id` e `to_stage_id`.
 * Quem lê só o primeiro tipo vê o negócio fechado pelo botão como se estivesse
 * aberto. A reabertura é sempre um movimento (`stage_changed`) para etapa aberta.
 *
 * A perda em LOTE grava os DOIS tipos para o mesmo fechamento: quem conta tem de
 * deduplicar por negócio.
 *
 * `demand_closed` tem um segundo escritor, que NÃO é passagem: o encerramento do
 * ATENDIMENTO (funções SQL, payload `{demanda_id, desfecho}`, desfechos
 * `resolvida`, `convertida`, `perdida`…), sem etapa nenhuma. Ele é filtrado no
 * banco, porque há um por atendimento encerrado e gastaria o teto de linhas.
 */

/** Para o `.in("type", …)`. O índice (organization_id, type, performed_at) serve aos dois. */
export const TIPOS_DE_PASSAGEM = ["stage_changed", "demand_closed"] as const;

/** Para o `.is(…, null)`, junto do `.in`: só o encerramento do atendimento tem esta chave. */
export const CHAVE_DO_ATENDIMENTO = "payload->>demanda_id";

/**
 * O fecho veio de levar o negócio para OUTRO funil (`/clone`)?
 *
 * A troca encerra a origem como `lost` para o negócio seguir no destino. Não é
 * perda comercial (migration 0266), e o rastro dela no payload é
 * `to_pipeline_id`. O `desfecho` entra na pergunta porque a troca que move o
 * MESMO negócio também grava `to_pipeline_id`, num `stage_changed` sem desfecho.
 */
export function ehIdaParaOutroFunil(payload: unknown): boolean {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) return false;
  const p = payload as Record<string, unknown>;
  return p.desfecho === "lost" && typeof p.to_pipeline_id === "string" && p.to_pipeline_id !== "";
}
