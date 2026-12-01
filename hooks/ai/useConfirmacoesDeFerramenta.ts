"use client";
/**
 * Confirmação nas ferramentas da IA (Leva 4, migration 1049).
 *
 * - `useConfirmacoesDeFerramenta`: a terceira fonte de IA › Sugestões — as chamadas de
 *   ferramenta que esperam a equipe (`GET /api/v1/ai/tool-confirmations`).
 * - `useDecidirConfirmacao`: aprovar (executa a ferramenta) ou recusar, devolvendo a revisão
 *   que a tela mostrou (`POST /api/v1/ai/tool-confirmations/{id}`).
 * - `useFerramentasDeConfirmacao` / `useMarcarConfirmacao`: as linhas de ferramenta de
 *   IA › Ações e a chave "pede confirmação".
 */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { showApiError } from "@/components/feedback/ApiErrorToast";
import { apiClient } from "@/lib/api/client";
import { ApiError } from "@/lib/api/types";

export interface ConfirmacaoDeFerramenta {
  id: string;
  tool_name: string;
  rotulo: string;
  args: Record<string, unknown>;
  revisao: string;
  contato: string | null;
  status: "pending" | "approved" | "dismissed" | "failed";
  resultado_codigo: string | null;
  proposed_at: string;
  decided_at: string | null;
  decided_by: string | null;
  agent_name: string | null;
}

export interface ConfirmacoesDeFerramenta {
  pending: ConfirmacaoDeFerramenta[];
  history: ConfirmacaoDeFerramenta[];
  pode_decidir: boolean;
}

export interface FerramentaDaTela {
  name: string;
  rotulo: string;
  explicacao: string;
  agentes: Array<{ id: string; name: string }> | null;
  pede_confirmacao: boolean | null;
}

const CHAVE_CONFIRMACOES = ["ai-tool-confirmations"] as const;
const CHAVE_FERRAMENTAS = ["ai-confirmacao-de-ferramentas"] as const;

export function useConfirmacoesDeFerramenta() {
  return useQuery({
    queryKey: CHAVE_CONFIRMACOES,
    queryFn: async () => {
      const res = await apiClient.get<{ data: ConfirmacoesDeFerramenta }>("/api/v1/ai/tool-confirmations");
      return res.data;
    },
  });
}

export function useDecidirConfirmacao() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (args: { id: string; decision: "approve" | "dismiss"; revisao: string; motivo?: string }) =>
      apiClient.post<{ data: { id: string; status: string; resultado_codigo?: string } }>(
        `/api/v1/ai/tool-confirmations/${args.id}`,
        {
          decision: args.decision,
          revisao: args.revisao,
          ...(args.motivo ? { motivo: args.motivo } : {}),
        },
      ),
    onError: (err) => {
      if (err instanceof ApiError && err.status === 409) qc.invalidateQueries({ queryKey: CHAVE_CONFIRMACOES });
      showApiError(err);
    },
    onSettled: () => {
      // Aprovar executa uma escrita no CRM: as telas que a mostram relêem.
      qc.invalidateQueries({ queryKey: CHAVE_CONFIRMACOES });
      for (const queryKey of [["board"], ["leads"], ["lead"], ["tasks"], ["contacts"], ["contact"]]) {
        qc.invalidateQueries({ queryKey });
      }
    },
  });
}

export function useFerramentasDeConfirmacao(inicial?: FerramentaDaTela[]) {
  return useQuery({
    queryKey: CHAVE_FERRAMENTAS,
    queryFn: async () => {
      const res = await apiClient.get<{ data: { ferramentas: FerramentaDaTela[] } }>(
        "/api/v1/ai/confirmacao-de-ferramentas",
      );
      return res.data.ferramentas;
    },
    ...(inicial ? { initialData: inicial } : {}),
  });
}

export function useMarcarConfirmacao() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (args: { name: string; pede_confirmacao: boolean }) =>
      apiClient.put<{ data: { name: string; pede_confirmacao: boolean } }>(
        `/api/v1/ai/confirmacao-de-ferramentas/${encodeURIComponent(args.name)}`,
        { pede_confirmacao: args.pede_confirmacao },
      ),
    onSettled: () => {
      qc.invalidateQueries({ queryKey: CHAVE_FERRAMENTAS });
    },
  });
}
