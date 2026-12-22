"use client";
import { useQuery } from "@tanstack/react-query";

import { apiClient } from "@/lib/api/client";
import type { AvisoDeRitmo } from "@/lib/messaging/ritmo-de-conversas-novas";

/** O envio invalida esta chave: é ele que abre conversa nova. */
export const CHAVE_DO_RITMO = "ritmo-de-conversas-novas";

/** Sem `retry`, e o erro some: um aviso que não carregou só não aparece. */
export function useRitmoDeConversasNovas(conversationId: string, habilitado: boolean) {
  return useQuery({
    queryKey: [CHAVE_DO_RITMO, conversationId],
    queryFn: async () =>
      (
        await apiClient.get<{ data: AvisoDeRitmo | null }>(
          `/api/v1/conversations/${conversationId}/ritmo-de-conversas-novas`,
        )
      ).data,
    enabled: habilitado,
    staleTime: 60_000,
    retry: false,
  });
}
