"use client";
/**
 * Sugestões de etiqueta do agente de IA (C20 do v49, migration 1046): a segunda
 * fonte de IA › Sugestões. Lê `GET /api/v1/tag-suggestions` e decide em
 * `POST /api/v1/tag-suggestions/{id}` (aprovar aplica a etiqueta).
 */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { showApiError } from "@/components/feedback/ApiErrorToast";
import { apiClient } from "@/lib/api/client";
import { ApiError } from "@/lib/api/types";

export interface SugestaoDeEtiqueta {
  id: string;
  tag: string;
  alvo: "contact" | "lead" | "conversation";
  alvo_id: string;
  alvo_rotulo: string | null;
  status: "pending" | "accepted" | "dismissed";
  proposed_at: string;
  decided_at: string | null;
  decided_by: string | null;
  agent_name: string | null;
}

export interface SugestoesDeEtiqueta {
  pending: SugestaoDeEtiqueta[];
  history: SugestaoDeEtiqueta[];
}

const QUERY_KEY = ["tag-suggestions"] as const;

export function useSugestoesDeEtiqueta() {
  return useQuery({
    queryKey: QUERY_KEY,
    queryFn: async () => {
      const res = await apiClient.get<{ data: SugestoesDeEtiqueta }>("/api/v1/tag-suggestions");
      return res.data;
    },
  });
}

export function useDecidirSugestaoDeEtiqueta() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (args: { id: string; decision: "accept" | "dismiss" }) =>
      apiClient.post<{ data: { id: string; status: string } }>(`/api/v1/tag-suggestions/${args.id}`, {
        decision: args.decision,
      }),
    onError: (err) => {
      if (err instanceof ApiError && err.status === 409) qc.invalidateQueries({ queryKey: QUERY_KEY });
      showApiError(err);
    },
    onSettled: () => {
      // Aprovar muda as etiquetas do registro: as listas que mostram etiqueta relêem.
      qc.invalidateQueries({ queryKey: QUERY_KEY });
      for (const queryKey of [["conversations"], ["conversation"], ["contacts"], ["contact"], ["board"]]) {
        qc.invalidateQueries({ queryKey });
      }
    },
  });
}
