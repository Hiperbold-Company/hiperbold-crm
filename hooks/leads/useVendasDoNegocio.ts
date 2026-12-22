"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { showApiError } from "@/components/feedback/ApiErrorToast";
import { apiClient } from "@/lib/api/client";
import { randomId } from "@/lib/random-id";
import type { VendaDoNegocio } from "@/lib/schemas/lead-vendas";

export function chaveDasVendas(leadId: string | null) {
  return ["lead-vendas", leadId] as const;
}

/** As vendas registradas de um negócio. `leadId = null` desliga; `undefined` é "ainda não sei". */
export function useVendasDoNegocio(leadId: string | null) {
  return useQuery({
    queryKey: chaveDasVendas(leadId),
    enabled: !!leadId,
    queryFn: async () => {
      const res = await apiClient.get<{ data: VendaDoNegocio[] }>(`/api/v1/leads/${leadId}/vendas`);
      if (!Array.isArray(res?.data)) throw new Error("vendas_fora_do_contrato");
      return res.data;
    },
  });
}

export interface NovaVenda {
  valor_cents: number;
  data: string;
  observacao: string | null;
}

/** Por quanto tempo uma tentativa sem resposta guarda a chave dela. */
const REAPROVEITA_CHAVE_MS = 10 * 60 * 1000;
/**
 * As vendas enviadas que ainda não confirmaram. Fica no MÓDULO: quem fecha a janela depois de um erro e
 * reenvia os mesmos dados manda a mesma chave, e o servidor devolve a venda que já gravou. Confirmou, a
 * entrada sai: a mesma compra feita de novo é uma recompra.
 */
const semConfirmacao = new Map<string, { chave: string; em: number }>();

/** Registrar e excluir vendas. Mexe no valor do negócio, no quadro e nos relatórios. */
export function useMutacoesDasVendas(leadId: string) {
  const qc = useQueryClient();
  // Também no erro: ele não garante que nada foi gravado, e a tela relê para a pessoa ver.
  const depois = () => {
    for (const queryKey of [
      chaveDasVendas(leadId),
      ["board"],
      ["timeline"],
      ["metrics"],
      ["previsao"],
      ["ultimas-compras"],
    ]) {
      void qc.invalidateQueries({ queryKey });
    }
  };

  const registrar = useMutation({
    mutationFn: async (venda: NovaVenda) => {
      const identidade = JSON.stringify([leadId, venda]);
      const anterior = semConfirmacao.get(identidade);
      const chave =
        anterior && Date.now() - anterior.em < REAPROVEITA_CHAVE_MS ? anterior.chave : randomId();
      semConfirmacao.set(identidade, { chave, em: Date.now() });
      const res = await apiClient.post<{ data: { id: string; lead_value_cents: number | null } }>(
        `/api/v1/leads/${leadId}/vendas`,
        venda,
        { idempotencyKey: chave },
      );
      semConfirmacao.delete(identidade);
      return res.data;
    },
    onError: showApiError,
    onSettled: depois,
  });

  const excluir = useMutation({
    mutationFn: (vendaId: string) => apiClient.delete(`/api/v1/leads/${leadId}/vendas/${vendaId}`),
    onError: showApiError,
    onSettled: depois,
  });

  return { registrar, excluir };
}
