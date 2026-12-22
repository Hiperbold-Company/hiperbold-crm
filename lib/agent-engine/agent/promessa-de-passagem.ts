import { detectHumanHandoffPromise } from '../guardrails/human-promise';

/** Só nome depois de "com/para/ao/à": "vou te passar o preço" não nomeia ninguém. */
const DESTINO = String.raw`\b(?:com|para|pra|pro|ao)\s+(?:(?:o|a)\s+)?`;

const semAcento = (t: string): string =>
  t.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();

/**
 * A IA disse ao cliente que alguém da equipe ia assumir? Lê o que de fato SAIU no turno.
 *
 * `handoffKeywords` é o vocabulário que a empresa escreveu para "isto exige uma pessoa":
 * nele cabem nomes ("Rosana") e assuntos ("preço"). Só vira alvo a palavra que aparece na
 * fala como DESTINO; sem isso, "vou te passar o preço" contaria como passagem.
 */
export function prometeuPassagemSemPassar(
  corpos: readonly string[],
  handoffKeywords: readonly string[],
): boolean {
  return corpos.some((corpo) => {
    // "à Rosana" é destino, "a garantia" não: a crase vira "ao" antes de o acento sumir.
    const texto = semAcento(corpo.normalize('NFC').replace(/(?<=^|\s)à(?=\s)/gi, 'ao'));
    const nomes = handoffKeywords.filter((palavra) => {
      const nome = semAcento(palavra).trim();
      return /^[a-z]{3,}$/.test(nome) && new RegExp(`${DESTINO}${nome}\\b`).test(texto);
    });
    return detectHumanHandoffPromise(corpo, nomes);
  });
}
