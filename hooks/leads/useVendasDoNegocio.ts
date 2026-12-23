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
const PENDENTES = "vendas-sem-confirmacao";

type Pendentes = Record<string, { chave: string; em: number }>;
/** Só para o navegador que recusa o `sessionStorage`. */
let memoria: Pendentes = {};

/**
 * As vendas enviadas que ainda não confirmaram, por aba (`sessionStorage`): quem fecha a janela ou recarrega
 * a página depois de um erro e reenvia os mesmos dados manda a mesma chave, e o servidor devolve a venda que
 * já gravou. Confirmou, a entrada sai: a mesma compra feita de novo é uma recompra. Guarda um resumo dos
 * dados, nunca a observação em claro.
 */
function lerPendentes(): Pendentes {
  let lido = memoria;
  try {
    const texto = window.sessionStorage.getItem(PENDENTES);
    if (texto) lido = JSON.parse(texto) as Pendentes;
  } catch {
    // Sem armazenamento, ou texto estragado: vale o que está na memória.
  }
  return Object.fromEntries(Object.entries(lido).filter(([, p]) => Date.now() - p.em < REAPROVEITA_CHAVE_MS));
}
function gravarPendentes(pendentes: Pendentes) {
  try {
    window.sessionStorage.setItem(PENDENTES, JSON.stringify(pendentes));
  } catch {
    memoria = pendentes;
  }
}

/** Resumo curto (FNV-1a) do que identifica a tentativa: quem separa duas vendas é valor, data e texto. */
function resumo(texto: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < texto.length; i += 1) h = Math.imul(h ^ texto.charCodeAt(i), 0x01000193);
  return (h >>> 0).toString(36);
}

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
      const identidade = [leadId, venda.valor_cents, venda.data, resumo(venda.observacao ?? "")].join("|");
      const pendentes = lerPendentes();
      const chave = pendentes[identidade]?.chave ?? randomId();
      gravarPendentes({ ...pendentes, [identidade]: { chave, em: Date.now() } });
      const res = await apiClient.post<{ data: { id: string; lead_value_cents: number | null } }>(
        `/api/v1/leads/${leadId}/vendas`,
        venda,
        { idempotencyKey: chave },
      );
      const { [identidade]: _confirmada, ...restantes } = lerPendentes();
      gravarPendentes(restantes);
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
