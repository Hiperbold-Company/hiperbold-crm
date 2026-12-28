"use client";
import { useQuery } from "@tanstack/react-query";
import { apiClient } from "@/lib/api/client";

export interface UsoDasEtiquetas {
  /** Os nomes do vocabulário que contêm a busca, de qualquer origem. */
  tags: string[];
  /** Quantos contatos têm cada nome. Ausente se o servidor não informou. */
  usoEmContatos?: Record<string, number>;
}

/** A busca de `useContactTagVocabulary` com o uso em contatos de cada nome. A chave começa
 * igual à dele para as mesmas invalidações alcançarem as duas. */
export function useUsoDasEtiquetas(orgId: string, busca: string) {
  return useQuery({
    queryKey: ["contact-tag-vocabulary", orgId, busca, "uso"],
    enabled: busca !== "",
    staleTime: 5 * 60_000,
    queryFn: async ({ signal }): Promise<UsoDasEtiquetas> => {
      const res = await apiClient.get<{ data: string[]; meta?: { uso_em_contatos?: Record<string, number> } }>(
        "/api/v1/contact-tags?busca=" + encodeURIComponent(busca),
        { signal },
      );
      return { tags: res.data, usoEmContatos: res.meta?.uso_em_contatos };
    },
  });
}
