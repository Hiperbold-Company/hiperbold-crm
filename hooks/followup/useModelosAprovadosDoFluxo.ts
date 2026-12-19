"use client";
import { useQuery } from "@tanstack/react-query";

import { apiClient } from "@/lib/api/client";
import type { ModeloAprovadoDoFluxo } from "@/lib/followup/modelos-aprovados";

/**
 * Modelos aprovados do canal que um passo de fluxo consegue enviar sozinho — o
 * único envio que passa com a janela de 24 h fechada. Ver
 * `lib/followup/modelos-aprovados.ts` para o que entra na lista e por quê.
 *
 * `conexao`: só os modelos daquela conexão; `null` = ainda sem conexão escolhida,
 * e nada é buscado. Ausente = os de toda a organização.
 */
export function useModelosAprovadosDoFluxo(conexao?: string | null) {
  return useQuery({
    queryKey: ["followup-modelos-aprovados", conexao === undefined ? "todas" : conexao],
    enabled: conexao !== null,
    queryFn: async () =>
      apiClient.get<{ data: ModeloAprovadoDoFluxo[] }>(
        `/api/v1/ai/followup-flows/modelos-aprovados${conexao ? `?channel_session_id=${encodeURIComponent(conexao)}` : ""}`,
      ),
    staleTime: 60_000,
    select: (res) => res.data,
  });
}
