"use client";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";

import { showApiError } from "@/components/feedback/ApiErrorToast";
import { useT } from "@/hooks/i18n/useT";
import { apiClient } from "@/lib/api/client";
import type { ImpactoDeDesligar } from "@/lib/team/impacto-recebe-atendimento";

/** O que muda se a pessoa deixar de receber. Só pergunta com a confirmação aberta, e sempre de novo. */
export function useImpactoDeDesligar(userId: string, ligado: boolean) {
  return useQuery({
    queryKey: ["team", "recebe-atendimento", userId],
    enabled: ligado,
    staleTime: 0,
    queryFn: async () =>
      (await apiClient.get<{ data: ImpactoDeDesligar }>(`/api/v1/team/${userId}/recebe-atendimento`)).data,
  });
}

export function useMudarRecebeAtendimento() {
  const qc = useQueryClient();
  const t = useT();
  return useMutation({
    mutationFn: async ({ userId, recebe }: { userId: string; recebe: boolean }) =>
      apiClient.patch(`/api/v1/team/${userId}/recebe-atendimento`, { recebe_atendimento: recebe }),
    onError: (err) => showApiError(err),
    onSuccess: (_r, { recebe }) => {
      toast.success(recebe ? t("Esta pessoa voltou a receber atendimento.") : t("Esta pessoa não recebe mais atendimento."));
      // Prefixo: membros, atendentes, setores e a lista de responsáveis saem todos da mesma marca.
      void qc.invalidateQueries({ queryKey: ["team"] });
      void qc.invalidateQueries({ queryKey: ["agenda"] });
    },
  });
}
