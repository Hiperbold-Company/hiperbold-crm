"use client";
import { useQuery } from "@tanstack/react-query";
import { apiClient } from "@/lib/api/client";

export interface ContinuaParaResponder {
  id: string;
  nome: string | null;
  propria: boolean;
  channel_session_id: string | null;
}

export interface MeuNumeroParaResponder {
  channel_session_id: string;
  display_name: string | null;
  phone_number: string | null;
}

export interface OndeResponder {
  continua: ContinuaParaResponder | null;
  meu_numero: MeuNumeroParaResponder | null;
}

/**
 * Para onde ir quando a caixa de resposta trava no modo "só a conexão própria"
 * (QUEBRA 2): a conversa do mesmo contato no meu número (`continua`) ou, sem
 * ela, o meu número para onde a conversa seguiria (`meu_numero`). Só pergunta
 * quando `ligado`.
 */
export function useOndeResponder(conversationId: string, ligado: boolean) {
  return useQuery({
    queryKey: ["conversations", conversationId, "onde-responder"],
    queryFn: async () =>
      apiClient.get<{ data: OndeResponder }>(`/api/v1/conversations/${conversationId}/onde-responder`),
    enabled: ligado && conversationId !== "",
    staleTime: 15_000,
    select: (res) => res.data,
  });
}
