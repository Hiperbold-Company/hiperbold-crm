"use client";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { showApiError } from "@/components/feedback/ApiErrorToast";
import { CHAVE_DO_RITMO } from "@/hooks/inbox/useRitmoDeConversasNovas";
import { apiClient } from "@/lib/api/client";
import { ApiError } from "@/lib/api/types";
import { randomId } from "@/lib/random-id";
import type { EnvioDeProdutos, ResultadoDoEnvioDeProdutos } from "@/lib/schemas/envio-de-produtos";

interface EnviarArgs {
  conversationId: string;
  envio: EnvioDeProdutos;
}

/** Vários produtos levam a pausa do número entre um e outro: a resposta demora mais que a de um envio comum. */
const PRAZO_MS = 90_000;

/** Por quanto tempo o mesmo pedido depois de um erro ainda é "tentar de novo" (igual a `useSendMessage`). */
const REAPROVEITA_CHAVE_MS = 2 * 60 * 1000;

/**
 * A chave do pedido que falhou há pouco. Se a conexão caiu, os produtos podem ter saído: repetir com a
 * MESMA chave devolve o resultado do primeiro envio em vez de mandar duas vezes.
 */
const chaves = new Map<string, { chave: string; falhouEm: number }>();

/**
 * O pedido falhou sem dizer se algo saiu: rede, prazo, erro inesperado do servidor ou o mesmo pedido
 * ainda em curso. As demais recusas acontecem antes do canal.
 */
export const envioIncerto = (err: unknown) =>
  !(err instanceof ApiError) || err.code === "internal_error" || err.code === "idempotency_in_progress";

export function useEnviarProdutos() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async ({ conversationId, envio }: EnviarArgs) => {
      const identidade = JSON.stringify([conversationId, envio]);
      const anterior = chaves.get(identidade);
      const idempotencyKey =
        anterior && Date.now() - anterior.falhouEm < REAPROVEITA_CHAVE_MS ? anterior.chave : randomId();
      chaves.delete(identidade);
      try {
        const res = await apiClient.post<{ data: ResultadoDoEnvioDeProdutos }>(
          `/api/v1/conversations/${conversationId}/produtos`,
          envio,
          { idempotencyKey, timeoutMs: PRAZO_MS },
        );
        return res.data;
      } catch (err) {
        chaves.set(identidade, { chave: idempotencyKey, falhouEm: Date.now() });
        throw err;
      }
    },
    // O incerto a tela do seletor explica, por produto.
    onError: (err) => {
      if (!envioIncerto(err)) showApiError(err);
    },
    onSettled: (_data, _err, { conversationId }) => {
      void qc.invalidateQueries({ queryKey: ["messages", conversationId] });
      void qc.invalidateQueries({ queryKey: ["conversations"] });
      void qc.invalidateQueries({ queryKey: [CHAVE_DO_RITMO, conversationId] });
    },
  });
}
