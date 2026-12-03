"use client";
import { useQuery } from "@tanstack/react-query";
import { apiClient } from "@/lib/api/client";
import type { ResumoDoPainel } from "@/lib/admin/resumo-do-painel";

interface ResumoResponse {
  data: ResumoDoPainel;
}

/** Contagens do Painel e do menu da Plataforma. Só com o redesign ligado (`enabled`). */
export function useAdminDashboardResumo(enabled = true) {
  return useQuery({
    queryKey: ["admin", "dashboard", "resumo"],
    queryFn: () =>
      apiClient.get<ResumoResponse>("/api/v1/admin/dashboard/resumo").then((r) => r.data),
    enabled,
    staleTime: 15_000,
    refetchInterval: 30_000,
  });
}
