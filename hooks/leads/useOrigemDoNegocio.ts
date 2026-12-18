"use client";
import { useQuery } from "@tanstack/react-query";

import { apiClient } from "@/lib/api/client";
import type { OrigemDoNegocio } from "@/lib/leads/bloco-de-origem";

/**
 * A origem do negócio (bloco "Origem" do dossiê), pedida à parte do negócio.
 *
 * Separada porque pode esperar a plataforma de anúncios responder os nomes da
 * campanha: o dossiê abre com o resto e o bloco chega quando chegar. Sem toast
 * de erro, como `useHierarquiaDoAnuncio`: a falha aqui é a ausência de um bloco
 * só-leitura, não a da tela.
 */
export function useOrigemDoNegocio(leadId: string | null) {
  return useQuery({
    queryKey: ["lead", leadId, "origem"],
    enabled: !!leadId,
    staleTime: 5 * 60 * 1000,
    retry: false,
    queryFn: async () => {
      const r = await apiClient.get<{ data: OrigemDoNegocio }>(`/api/v1/leads/${leadId}/origem`);
      return r.data;
    },
  });
}
