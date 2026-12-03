"use client";
/**
 * Ferramentas da IA na tela IA › Ações (Leva 4, migration 1050).
 *
 * - `useLigarFerramenta`: a chave Ligar/Desligar da organização
 *   (`PUT /api/v1/ai/ferramentas/{name}/ligada`); relê as linhas de ferramenta.
 * - `useUltimasExecucoes`: as execuções mais recentes de uma ferramenta, só quando o painel dela
 *   está aberto (`GET /api/v1/ai/ferramentas/{name}/execucoes`).
 */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { apiClient } from "@/lib/api/client";
import { CHAVE_FERRAMENTAS } from "@/hooks/ai/useConfirmacoesDeFerramenta";

export interface ExecucaoDaFerramenta {
  executada_em: string;
  agente: { id: string; name: string | null } | null;
  estado: "ok" | "falhou" | "bloqueada" | null;
  /** A conversa do turno (1073); `null` = sem conversa a abrir. */
  conversa: { id: string; contato: string | null } | null;
}

export interface UltimasExecucoes {
  name: string;
  execucoes: ExecucaoDaFerramenta[];
  janela_dias: number;
}

export function useLigarFerramenta() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (args: { name: string; ligada: boolean }) =>
      apiClient.put<{ data: { name: string; ligada: boolean } }>(
        `/api/v1/ai/ferramentas/${encodeURIComponent(args.name)}/ligada`,
        { ligada: args.ligada },
      ),
    onSettled: () => {
      void qc.invalidateQueries({ queryKey: CHAVE_FERRAMENTAS });
    },
  });
}

export function useUltimasExecucoes(nome: string) {
  return useQuery({
    queryKey: ["ai-ferramenta-execucoes", nome],
    queryFn: async () => {
      const res = await apiClient.get<{ data: UltimasExecucoes }>(
        `/api/v1/ai/ferramentas/${encodeURIComponent(nome)}/execucoes`,
      );
      return res.data;
    },
  });
}
