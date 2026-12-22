"use client";
import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { apiClient } from "@/lib/api/client";

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export interface AdminTenantRow {
  id: string;
  slug: string;
  display_name: string;
  legal_name: string | null;
  cnpj: string | null;
  status: string;
  onboarded_at: string | null;
  suspended_at: string | null;
  /** `administrativa` | `cobranca` — a de cobrança não sai pela rota /reactivate. */
  suspended_kind: string | null;
  created_at: string;
  user_count: Array<{ count: number }> | null;
  conversations_count: Array<{ count: number }> | null;
  /** Só a listagem da tela preenche (não o export): nome do plano da empresa; `null` = leitura falhou. */
  plan_name?: string | null;
  /** Só a listagem: `billing_contracts.status` (avaliacao, ativa, atrasada, suspensa, cancelada); `isenta` = sem contrato; `null` = leitura falhou. */
  assinatura_estado?: string | null;
  /** Nome do plano do contrato, quando há. */
  assinatura_plano?: string | null;
  /** Canais conectados (WhatsApp etc. com status WORKING, não arquivados). */
  connections_count?: number;
}

export interface AdminTenantsFilters {
  q?: string;
  status?: "active" | "suspended" | "onboarding" | "redacted";
}

interface ListResponse {
  data: AdminTenantRow[];
  meta?: { cursor?: string | null; has_more?: boolean };
}

// ---------------------------------------------------------------------------
// Hook
// ---------------------------------------------------------------------------

export function useAdminTenants(filters: AdminTenantsFilters = {}) {
  return useInfiniteQuery({
    queryKey: ["admin", "tenants", filters] as const,
    initialPageParam: undefined as string | undefined,
    queryFn: async ({ pageParam }) => {
      const qs = new URLSearchParams();
      if (filters.q) qs.set("q", filters.q);
      if (filters.status) qs.set("status", filters.status);
      if (pageParam) qs.set("cursor", pageParam);
      qs.set("limit", "30");
      return apiClient.get<ListResponse>(
        `/api/v1/admin/tenants?${qs.toString()}`,
      );
    },
    getNextPageParam: (last) =>
      last.meta?.has_more && last.meta.cursor ? last.meta.cursor : undefined,
    staleTime: 30_000,
  });
}

/**
 * TODAS as empresas, para o SELETOR de filtro de Auditoria e Usuários (a tabela segue no hook acima).
 *
 * O seletor usava o hook infinito sem nunca pedir a página seguinte: só as 30 primeiras empresas
 * existiam para o filtro. Aqui o cursor é seguido até acabar, com teto contra cursor que não anda.
 */
export function useAdminTenantsTodos() {
  return useQuery({
    queryKey: ["admin", "tenants", "todos"] as const,
    queryFn: async () => {
      const todos: AdminTenantRow[] = [];
      let cursor: string | undefined;
      for (let pagina = 0; pagina < 100; pagina += 1) {
        const qs = new URLSearchParams({ limit: "100" });
        if (cursor) qs.set("cursor", cursor);
        const res = await apiClient.get<ListResponse>(`/api/v1/admin/tenants?${qs.toString()}`);
        todos.push(...(res.data ?? []));
        const proximo = res.meta?.has_more ? res.meta.cursor : null;
        if (!proximo) break;
        cursor = proximo;
      }
      return todos;
    },
    staleTime: 30_000,
  });
}
