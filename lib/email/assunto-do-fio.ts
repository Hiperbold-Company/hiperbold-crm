/**
 * O assunto de uma resposta de e-mail: um `Re:` só, nunca uma pilha.
 *
 * O passo "mesma conversa" da cadência costuma nascer com `Re:` (quem escreve
 * copia o assunto anterior), e somar outro dava `Re: Re: Proposta`.
 */

/**
 * Marcas de resposta e encaminhamento dos clientes de e-mail (português, inglês,
 * alemão, sueco, finlandês, turco...). `R:` fica fora de propósito: não se
 * distingue de uma sigla de uma letra num assunto legítimo.
 */
const MARCA = /^\s*(?:re|res|enc|fwd|fw|aw|antw|sv|vs|tr|wg|ref)\s*(?:[[(]\d+[\])])?\s*:\s*/i;

/** O assunto sem marca de resposta na frente. No meio do texto, a marca fica. */
export function assuntoSemPrefixo(assunto: string | null | undefined): string {
  let atual = (assunto ?? "").trim();
  // Teto de voltas: assunto corrompido com centenas de `Re:` não vira tempo de CPU.
  for (let voltas = 0; voltas < 64; voltas += 1) {
    const seguinte = atual.replace(MARCA, "");
    if (seguinte === atual) break;
    atual = seguinte.trim();
  }
  return atual;
}

/** `Re: <assunto sem prefixo>`; assunto vazio devolve só `Re:`. */
export function assuntoDeResposta(assunto: string | null | undefined): string {
  const base = assuntoSemPrefixo(assunto);
  return base ? `Re: ${base}` : "Re:";
}
