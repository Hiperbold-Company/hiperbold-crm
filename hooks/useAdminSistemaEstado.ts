"use client";
import { useQuery } from "@tanstack/react-query";
import { apiClient } from "@/lib/api/client";
import type { EstadoDoSistema } from "@/lib/admin/estado-do-sistema";

interface EstadoResponse {
  data: EstadoDoSistema;
}

export function useAdminSistemaEstado() {
  return useQuery({
    queryKey: ["admin", "sistema", "estado"],
    queryFn: () =>
      apiClient.get<EstadoResponse>("/api/v1/admin/sistema/estado").then((r) => r.data),
    staleTime: 15_000,
    refetchInterval: 30_000,
  });
}
