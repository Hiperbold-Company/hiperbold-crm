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
import { toast } from "sonner";

import { showApiError } from "@/components/feedback/ApiErrorToast";
import { apiClient } from "@/lib/api/client";
import { ApiError } from "@/lib/api/types";
import { useT } from "@/hooks/i18n/useT";

export interface ConfirmacaoDeFerramenta {
  id: string;
  tool_name: string;
  rotulo: string;
  args: Record<string, unknown>;
  /** Nome do argumento → rótulo do id resolvido na organização (negócio, etapa, responsável). */
  rotulos?: Record<string, string>;
  /** Pendente há mais de 7 dias: aprovar não executa. */
  vencida?: boolean;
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
  /** Aprovadas no mês (contagem exata do servidor); `null` = a contagem falhou. */
  aprovadas_no_mes?: number | null;
}

export interface FerramentaDaTela {
  name: string;
  rotulo: string;
  explicacao: string;
  agentes: Array<{ id: string; name: string }> | null;
  pede_confirmacao: boolean | null;
  /** Chave Ligar/Desligar da organização (migration 1050); `null` = não lida. */
  ligada: boolean | null;
  /** Chamadas dos agentes no mês; `null` = não contado. */
  usos_no_mes: number | null;
}

const CHAVE_CONFIRMACOES = ["ai-tool-confirmations"] as const;
/** As linhas de ferramenta de IA › Ações. A chave Ligar/Desligar (`useFerramentasDaIa`) também relê. */
export const CHAVE_FERRAMENTAS = ["ai-confirmacao-de-ferramentas"] as const;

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
  const t = useT();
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
    onSuccess: (res) => {
      // Aprovada e não feita: a equipe precisa saber na hora, não só no histórico.
      if (res.data.status !== "failed") return;
      const codigo = res.data.resultado_codigo;
      toast.error(
        codigo === "vencida"
          ? t("Vencida: pedida há mais de 7 dias, a ação não foi feita.")
          : codigo === "argumentos_mudaram"
            ? t("Os dados mudaram desde o pedido (o negócio ou o escopo não são mais os mesmos), e a ação não foi feita.")
            : codigo === "ferramenta_desligada"
              ? t("A ação não foi feita: esta ferramenta foi desligada em IA › Ações.")
              : t("Aprovada, mas não foi possível fazer a ação. Motivo técnico: {codigo}").replace("{codigo}", codigo ?? "—"),
      );
    },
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
