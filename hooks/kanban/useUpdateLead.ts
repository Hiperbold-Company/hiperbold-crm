"use client";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { apiClient } from "@/lib/api/client";
import { liberarEcoLocal, marcarEcoLocal } from "@/lib/kanban/local-echo";
import { showApiError } from "@/components/feedback/ApiErrorToast";
import type { Lead } from "@/lib/types/leads";
import { etiquetasEfetivas } from "@/lib/contacts/etiquetas-efetivas";
import type { BoardData } from "@/lib/kanban/types";
import type { UpdateLeadInput } from "@/lib/schemas/leads";

/**
 * O CARIMBO DA RESPOSTA VOLTA PARA O CACHE (issue #916).
 *
 * As três mutações desta família — ganhar, perder e editar — recebiam o lead
 * atualizado na resposta e o jogavam fora: só `invalidateQueries` no
 * `onSettled`. Entre a resposta e o refetch chegar, o card no cache de
 * `["board", pipelineId]` continua com o `updated_at` de antes — e é DESSE
 * cache que `components/kanban/KanbanBoard.tsx` tira o `expected_updated_at` do
 * arrasto. Editar o negócio no dossiê e arrastá-lo em seguida dava 409, pelo
 * mesmo mecanismo que o arrasto repetido já dava (e que `useMoveCard` corrigiu).
 *
 * A fusão é ampla (`{ ...card, ...lead }`) pelo mesmo motivo de lá: a resposta
 * traz `status` e `closed_at`, escritos pelo gatilho `fn_crm_lead_close_on_stage`,
 * que o card precisa para parar de aparecer como negócio aberto.
 */
/**
 * A resposta da escrita traz `tags` = a coluna crua do negócio; no quadro,
 * `tags` é a lista EFETIVA (contato + negócio, migration 1180) e a crua mora
 * em `tags_do_negocio`. Sem isto o editor da etiqueta do negócio partiria de
 * uma lista velha até o quadro recarregar.
 */
export function mesclaNoQuadro(atual: Lead, gravado: Lead): Lead {
  if (!Array.isArray(gravado.tags)) return { ...atual, ...gravado };
  // Negócio com contato (parte 2a): a resposta já traz a efetiva em `tags`, a
  // crua em `tags_do_negocio` e as do contato em `contact_tags` — nada a recalcular.
  if (Array.isArray(gravado.tags_do_negocio)) return { ...atual, ...gravado };
  return {
    ...atual,
    ...gravado,
    tags_do_negocio: gravado.tags,
    tags: etiquetasEfetivas(atual.contact_tags ?? null, gravado.tags),
  };
}

function gravaLeadNoQuadro(
  qc: ReturnType<typeof useQueryClient>,
  queryKey: readonly unknown[],
  leadId: string,
  lead: Lead | undefined,
): void {
  if (!lead) return;
  qc.setQueryData<BoardData>(queryKey, (atual) =>
    atual
      ? { ...atual, leads: atual.leads.map((l) => (l.id === leadId ? mesclaNoQuadro(l, lead) : l)) }
      : atual,
  );
}

interface WinArgs {
  leadId: string;
}
interface LoseArgs {
  leadId: string;
  lostReason: string;
  /** O texto de "Outro motivo": vai à parte, nunca como `lost_reason`. */
  lostReasonDetail?: string;
}

export function useWinLead(pipelineId: string) {
  const qc = useQueryClient();
  const queryKey = ["board", pipelineId] as const;
  return useMutation({
    mutationFn: async ({ leadId }: WinArgs) => {
      marcarEcoLocal(leadId);
      return apiClient.post<{ data: Lead }>(`/api/v1/leads/${leadId}/win`, {});
    },
    onSuccess: (res, { leadId }) => {
      gravaLeadNoQuadro(qc, queryKey, leadId, res?.data);
    },
    onError: showApiError,
    onSettled: (_data, _err, { leadId }) => {
      liberarEcoLocal(leadId);
      qc.invalidateQueries({ queryKey });
    },
  });
}

export function useLoseLead(pipelineId: string) {
  const qc = useQueryClient();
  const queryKey = ["board", pipelineId] as const;
  return useMutation({
    mutationFn: async ({ leadId, lostReason, lostReasonDetail }: LoseArgs) => {
      marcarEcoLocal(leadId);
      return apiClient.post<{ data: Lead }>(`/api/v1/leads/${leadId}/lose`, {
        lost_reason: lostReason,
        ...(lostReasonDetail ? { lost_reason_detail: lostReasonDetail } : {}),
      });
    },
    onSuccess: (res, { leadId }) => {
      gravaLeadNoQuadro(qc, queryKey, leadId, res?.data);
    },
    onError: showApiError,
    onSettled: (_data, _err, { leadId }) => {
      liberarEcoLocal(leadId);
      qc.invalidateQueries({ queryKey });
    },
  });
}

interface MoveToPipelineArgs {
  leadId: string;
  targetPipelineId: string;
  /**
   * A etapa de ENTRADA no funil destino (issue #3643). Ausente ou `null` é o
   * comportamento de sempre: o servidor escolhe a primeira etapa aberta
   * (`escolheEtapaDeDestino`). Não vai como `null` no corpo porque o schema
   * aceita `stage_id` só como uuid — e porque "não escolhi" não é um pedido.
   */
  targetStageId?: string | null;
}

/**
 * Levar o negócio para OUTRO funil — `POST /api/v1/leads/[id]/mover-para-outro-funil`.
 *
 * É o MESMO negócio que muda de funil (decisão do dono do produto, 07/12/2026):
 * nada é clonado nem encerrado como perdido. O card sai DESTE quadro na hora
 * (ele não pertence mais a este funil) e os dois quadros, o de origem e o de
 * destino, são relidos.
 */
export function useMoveLeadToPipeline(pipelineId: string) {
  const qc = useQueryClient();
  const queryKey = ["board", pipelineId] as const;
  return useMutation({
    mutationFn: async ({ leadId, targetPipelineId, targetStageId }: MoveToPipelineArgs) => {
      marcarEcoLocal(leadId);
      return apiClient.post<{ data: { lead: Lead } }>(
        `/api/v1/leads/${leadId}/mover-para-outro-funil`,
        {
          pipeline_id: targetPipelineId,
          // Sem escolha, quem decide a etapa é o servidor (a primeira aberta).
          ...(targetStageId ? { stage_id: targetStageId } : {}),
        },
      );
    },
    onSuccess: (_res, { leadId }) => {
      qc.setQueryData<BoardData>(queryKey, (atual) =>
        atual ? { ...atual, leads: atual.leads.filter((l) => l.id !== leadId) } : atual,
      );
    },
    onError: showApiError,
    onSettled: (_data, _err, { leadId, targetPipelineId }) => {
      liberarEcoLocal(leadId);
      qc.invalidateQueries({ queryKey });
      qc.invalidateQueries({ queryKey: ["board", targetPipelineId] });
    },
  });
}

interface EditArgs {
  leadId: string;
  patch: UpdateLeadInput;
}

export function useEditLead(pipelineId: string) {
  const qc = useQueryClient();
  const queryKey = ["board", pipelineId] as const;
  return useMutation({
    mutationFn: async ({ leadId, patch }: EditArgs) => {
      // Minha própria ação não pulsa: o feedback dela já é a mudança na tela.
      marcarEcoLocal(leadId);
      return apiClient.patch<{ data: Lead }>(`/api/v1/leads/${leadId}`, patch);
    },
    onSuccess: (res, { leadId }) => {
      gravaLeadNoQuadro(qc, queryKey, leadId, res?.data);
    },
    onError: showApiError,
    onSettled: (_data, _err, { leadId }) => {
      liberarEcoLocal(leadId);
      qc.invalidateQueries({ queryKey });
    },
  });
}
