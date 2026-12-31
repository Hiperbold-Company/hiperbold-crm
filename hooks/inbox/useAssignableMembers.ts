"use client";
import { useQuery } from "@tanstack/react-query";
import { apiClient } from "@/lib/api/client";

export interface AssignableMember {
  user_id: string;
  role: string;
  full_name: string | null;
  /** `false` = só para filtro e nome; a lista de ESCOLHA passa por `quemPodeSerEscolhido`. */
  recebe_atendimento?: boolean;
}

/**
 * G3-01: membros ativos agent+ da org. Serve filtro e nome (lista inteira) e ESCOLHA de responsável, que tira
 * quem não recebe atendimento com `quemPodeSerEscolhido` (`lib/team/recebe-atendimento.ts`).
 */
export function useAssignableMembers(enabled: boolean) {
  return useQuery({
    queryKey: ["team", "assignable"],
    queryFn: async () =>
      (await apiClient.get<{ data: AssignableMember[] }>("/api/v1/team/assignable")).data,
    enabled,
    staleTime: 60_000,
  });
}
