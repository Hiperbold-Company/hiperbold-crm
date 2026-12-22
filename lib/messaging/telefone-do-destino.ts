/**
 * O telefone de quem RECEBE quando a resposta sai pelo chat da última recebida
 * (ficha com telefone extra): é ele, e não o principal da ficha, que a lista de
 * números de teste confere. `chat` já vem validado por quem leu a mensagem.
 *
 * O `@lid` não traz número. Só vale quando é o da própria ficha, e aí o telefone é
 * o principal dela; senão `null`, e quem confere não libera.
 */
export function telefoneDoDestino(
  chat: string,
  ficha: { phoneNumber: string | null | undefined; waLid: string | null | undefined },
): string | null {
  if (chat.endsWith("@lid")) {
    return ficha.waLid && chat === `${ficha.waLid}@lid` ? (ficha.phoneNumber ?? null) : null;
  }
  const numero = /^([0-9]+)@/.exec(chat)?.[1];
  return numero && !chat.endsWith("@g.us") ? `+${numero}` : null;
}
