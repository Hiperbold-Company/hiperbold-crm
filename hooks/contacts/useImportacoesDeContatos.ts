"use client";
import { useQuery } from "@tanstack/react-query";

import { apiClient } from "@/lib/api/client";
import type { LoteDeImportacaoDeContatos } from "@/app/api/v1/contacts/imports/route";

export type { LoteDeImportacaoDeContatos };

/**
 * Histórico das importações de planilha de contatos (aba "Importações").
 * A chave começa com `contacts` para que a importação nova (que invalida
 * `["contacts"]`) refaça a lista junto.
 */
export function useImportacoesDeContatos(opts: { enabled: boolean }) {
  return useQuery({
    queryKey: ["contacts", "imports"],
    queryFn: async () => {
      const r = await apiClient.get<{ data: LoteDeImportacaoDeContatos[] }>("/api/v1/contacts/imports");
      return r.data;
    },
    enabled: opts.enabled,
    staleTime: 15_000,
  });
}
