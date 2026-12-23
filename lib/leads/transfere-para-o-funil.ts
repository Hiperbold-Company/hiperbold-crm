import type { SupabaseClient } from "@supabase/supabase-js";

import type { HandlerCtx } from "@/lib/api/handlers/types";
import { moverParaOutroFunilHandler } from "@/app/api/v1/leads/_handler";
import { ApiError } from "@/lib/api/types";
import { STATUS_RECUSA_DO_PLANO } from "@/lib/billing/planos/recusa-do-plano";
import {
  escolheEtapaDeDestino,
  recusaTrocaDeFunil,
  type EtapaDoFunil,
  type OrigemParaClonar,
} from "@/lib/leads/clonar-para-funil";

/**
 * As colunas que os caminhos automáticos leem do negócio de origem. A troca em
 * si só precisa de `id`, `pipeline_id` e `status`; o resto é o que o roteador de
 * intenção usa para escolher o alvo e abrir o card adicional (#2799).
 */
export const COLUNAS_DA_ORIGEM =
  "id, pipeline_id, status, title, description, contact_id, value_cents, valor_pelas_vendas, valor_digitado_cents, currency, " +
  "owner_user_id, owner_agent_id, expected_close_date, tags, source, custom_fields, source_metadata";

/** A linha do negócio de origem, como a automação e o roteador a leem. */
export type OrigemDaTransferencia = OrigemParaClonar;

/**
 * Leva o MESMO negócio para uma etapa de outro funil — a troca de funil dos
 * caminhos AUTOMÁTICOS: a ação de automação `create_or_move_lead` (#992, #2155)
 * e o roteador de intenção (`lib/agent-engine/agent/destino-da-intencao.ts`).
 *
 * Decisão do dono do produto (07/12/2026): trocar o funil de um negócio move o
 * mesmo negócio, nunca clona e encerra a origem como perdida. É a mesma
 * operação da tela (`POST /api/v1/leads/[id]/mover-para-outro-funil`) e do bloco
 * "Mover negócio" com `trocar_funil`: `moverParaOutroFunilHandler`, que passa a
 * trava do banco (`fn_mover_negocio_para_outro_funil`, migration 1013).
 *
 * As guardas, na ordem da rota da tela:
 *  - só negócio ABERTO (`recusaTrocaDeFunil` aqui, e de novo DENTRO do handler
 *    com `exigirAberto`, na leitura cujo `updated_at` trava a RPC);
 *  - a etapa escolhida precisa ser do funil de destino, e sem etapa vale a
 *    primeira aberta (`escolheEtapaDeDestino`); etapa de fechamento é recusada
 *    — o handler sozinho aceitaria ganho/perda, e o roteador manda etapa nula;
 *  - campos obrigatórios da etapa de DESTINO (e motivo de ganho/perda) são do
 *    handler. A régua da etapa de perda da ORIGEM deixou de existir aqui: a
 *    origem não é mais encerrada.
 *
 * `razaoNaTimeline` diz QUEM levou o card (a automação ou o roteador) e entra na
 * linha do tempo da troca, depois de "Movido do funil X para o funil Y".
 *
 * Devolve a recusa em vez de lançar: toda recusa de negócio do handler (4xx de
 * `ApiError`) acontece antes da única escrita (a RPC é atômica), então
 * `{ ok: false }` sempre quer dizer "nada mudou". O teto do plano (402) e falha
 * de banco (5xx) seguem LANÇANDO — quem chama já tem o tratamento deles.
 */
export async function levaParaOFunil(
  admin: SupabaseClient,
  organizationId: string,
  handlerCtx: HandlerCtx,
  origem: { id: string; pipeline_id: string; status: string },
  pipelineId: string,
  stageId: string | null,
  razaoNaTimeline: string,
): Promise<{ ok: true; lead: Record<string, unknown> } | { ok: false; error: string }> {
  const recusa = recusaTrocaDeFunil(origem, pipelineId);
  if (recusa) return { ok: false, error: recusa.code };

  const { data: etapas, error: etapasErr } = await admin
    .from("crm_stages")
    .select("id, pipeline_id, position, is_won, is_lost, is_archived")
    .eq("organization_id", organizationId)
    .eq("pipeline_id", pipelineId)
    .eq("is_archived", false)
    .order("position", { ascending: true });
  // Falha de leitura é falha de banco, não recusa de negócio: LANÇA (5xx), para o
  // texto cru do Postgres nunca chegar ao aviso da Central nem à aba Atividade.
  if (etapasErr) {
    throw new ApiError(500, "internal_error", undefined, handlerCtx.requestId, etapasErr.message);
  }

  const destino = escolheEtapaDeDestino((etapas ?? []) as EtapaDoFunil[], stageId);
  if (!destino.ok) return { ok: false, error: destino.code };

  const mover = () =>
    moverParaOutroFunilHandler(admin, handlerCtx, origem.id, {
      to_stage_id: destino.etapa.id,
      reason: razaoNaTimeline,
      exigirAberto: true,
    });

  try {
    let lead: Record<string, unknown>;
    try {
      lead = await mover();
    } catch (err) {
      // O negócio mudou de etapa entre a leitura do handler e a RPC (409): a
      // trava só diz "tente de novo", e o handler relê a linha a cada chamada.
      // UMA nova tentativa; se o 409 voltar, vale a recusa.
      if (err instanceof ApiError && err.status === 409 && err.code === "lead_stage_changed_concurrent") {
        lead = await mover();
      } else {
        throw err;
      }
    }
    return { ok: true, lead };
  } catch (err) {
    if (err instanceof ApiError && err.status < 500 && err.status !== STATUS_RECUSA_DO_PLANO) {
      return { ok: false, error: err.code };
    }
    throw err;
  }
}
