"use client";

import { useQuery } from "@tanstack/react-query";

import type { DadoDaEmpresaNaTela } from "@/components/inbox/LeadEnrichment";
import { apiClient } from "@/lib/api/client";
import type { StatusDoEnriquecimento } from "@/lib/enriquecimento/regras";
import type { PersonalizacaoProspeccao } from "@/lib/prospecting/personalizar";

export type ResumoDaEmpresa = {
  enrichment: DadoDaEmpresaNaTela | null;
  enrichment_error: boolean;
  enriquecimento_status: StatusDoEnriquecimento | null;
  personalizacao: PersonalizacaoProspeccao | null;
};

/** A parte do `crm-summary` que o bloco "Sobre a empresa" da ficha lê. */
export function useResumoDaEmpresa(contactId: string, enabled = true) {
  return useQuery({
    queryKey: ["resumo-da-empresa", contactId],
    enabled: enabled && !!contactId,
    staleTime: 30_000,
    queryFn: async (): Promise<ResumoDaEmpresa> => {
      const r = await apiClient.get<{ data: Partial<ResumoDaEmpresa> }>(
        `/api/v1/contacts/${contactId}/crm-summary`,
      );
      return {
        enrichment: r.data.enrichment ?? null,
        enrichment_error: r.data.enrichment_error ?? false,
        enriquecimento_status: r.data.enriquecimento_status ?? null,
        personalizacao: r.data.personalizacao ?? null,
      };
    },
  });
}
