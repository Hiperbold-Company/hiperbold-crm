import { normalizarTermoDeBusca, termoSemAcento } from "@/lib/inbox/termo-de-busca";

/**
 * As partes do nome para a tela: o que a busca casou vai em destaque.
 *
 * A busca do contato ignora acento (`termoSemAcento`), então o destaque também:
 * quem digita "andreia" vê "Andréia" marcado. Sem casamento no nome (o número é
 * que casou), o nome sai inteiro sem destaque.
 */
export function partesDoNome(nome: string, termo: string): Array<{ texto: string; casa: boolean }> {
  const palavras = normalizarTermoDeBusca(termoSemAcento(termo)).split("*").filter(Boolean);
  if (palavras.length === 0) return [{ texto: nome, casa: false }];

  // O nome limpo pode ter outro tamanho ("ß" vira "ss"): cada letra limpa guarda
  // de que letra do nome ela veio.
  const letras = [...nome];
  let limpo = "";
  const origem: number[] = [];
  letras.forEach((letra, i) => {
    const l = termoSemAcento(letra);
    limpo += l;
    for (let k = 0; k < l.length; k++) origem.push(i);
  });

  const marcadas = new Set<number>();
  for (const palavra of palavras) {
    const de = limpo.indexOf(palavra);
    if (de < 0) continue;
    for (let k = de; k < de + palavra.length; k++) marcadas.add(origem[k]!);
  }

  const partes: Array<{ texto: string; casa: boolean }> = [];
  letras.forEach((letra, i) => {
    const casa = marcadas.has(i);
    const ultima = partes[partes.length - 1];
    if (ultima && ultima.casa === casa) ultima.texto += letra;
    else partes.push({ texto: letra, casa });
  });
  return partes.length > 0 ? partes : [{ texto: nome, casa: false }];
}
