"use client";
import { useQuery } from "@tanstack/react-query";

import type { StatusDoRelato } from "@/lib/relatos/regras";

export interface AdminRelatoRow {
  id: string;
  description: string;
  page_url: string | null;
  status: StatusDoRelato;
  created_at: string;
  empresa: string | null;
  usuario_email: string | null;
}

/** Quantos relatos a caixa mostra (só a primeira página; o resto mora em `/admin/relatos`). */
export const LIMITE_DE_RELATOS_NA_CAIXA = 30;

/**
 * Primeira página dos relatos de problema de todos os status (`GET /api/v1/admin/bug-reports`,
 * `status=todos`). Só a primeira página: a lista completa e a troca de status ficam em
 * `/admin/relatos`. Não depende de acompanhamento de empresa.
 */
export function useAdminRelatos(habilitado: boolean) {
  return useQuery({
    queryKey: ["admin", "relatos", "caixa"],
    enabled: habilitado,
    queryFn: async (): Promise<AdminRelatoRow[]> => {
      const res = await fetch(`/api/v1/admin/bug-reports?status=todos&limit=${LIMITE_DE_RELATOS_NA_CAIXA}`);
      if (!res.ok) throw new Error(String(res.status));
      return ((await res.json()) as { data: AdminRelatoRow[] }).data;
    },
  });
}
