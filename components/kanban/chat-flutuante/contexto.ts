"use client";
import { createContext, useContext } from "react";

/**
 * O pedido de abrir uma conversa por cima do funil. Fora da tela do funil (a
 * ficha do contato, por exemplo) não há provider e o valor é `null`: quem
 * pergunta segue levando ao Chat, como sempre.
 */
export interface ChatFlutuanteApi {
  abrir: (conversationId: string) => void;
}

export const ContextoDoChatFlutuante = createContext<ChatFlutuanteApi | null>(null);

export function useChatFlutuante(): ChatFlutuanteApi | null {
  return useContext(ContextoDoChatFlutuante);
}
