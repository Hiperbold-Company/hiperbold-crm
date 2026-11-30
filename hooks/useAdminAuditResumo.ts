"use client";
import { useQuery } from "@tanstack/react-query";

import { apiClient } from "@/lib/api/client";

export interface AdminAuditResumo {
  acoes_na_semana: number;
  desde: string;
}

/** KPI "ações na semana" da Auditoria da plataforma (contagem dos últimos 7 dias). */
export function useAdminAuditResumo() {
  return useQuery({
    queryKey: ["admin", "audit", "resumo"] as const,
    queryFn: () => apiClient.get<{ data: AdminAuditResumo }>("/api/v1/admin/audit/resumo").then((r) => r.data),
    staleTime: 60_000,
  });
}
