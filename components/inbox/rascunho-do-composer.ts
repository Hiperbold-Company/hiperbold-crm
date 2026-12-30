import type { RascunhoDoComposer } from "@/components/inbox/Composer";

/**
 * Há algo no compositor que a pessoa perderia ao sair da conversa? A ÚNICA régua:
 * o Chat e a janela do funil perguntam aqui, senão uma delas esquece um campo novo
 * (já aconteceu com o texto do modo que não está aberto).
 */
export function temRascunho(r: RascunhoDoComposer | undefined): r is RascunhoDoComposer {
  return Boolean(
    r && (r.texto || r.arquivos.length || r.modo === "note" || r.sugestaoUsada || r.outroModo?.texto),
  );
}
