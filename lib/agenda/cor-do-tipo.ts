/**
 * A COR DO TIPO DE AGENDAMENTO — um ponto, nunca o fundo.
 *
 * O fundo do compromisso na grade é a cor da PESSOA (trilha `--agenda-pessoa-N`,
 * decisão da migration 0186). A cor do tipo volta como um ponto pequeno e como a
 * legenda da tela (migration 1038). Por isso ela é guardada como POSIÇÃO (1..8)
 * na paleta fixa das etiquetas, medida em separação e contraste
 * (`PALETA_DE_ETIQUETAS`), e não como hex livre.
 */
import { NOME_DO_TOM, PALETA_DE_ETIQUETAS } from "@/lib/tags/cor-da-etiqueta";

/** Quantas posições a paleta tem — o CHECK do banco usa o mesmo 1..8. */
export const TOTAL_DE_CORES_DO_TIPO = PALETA_DE_ETIQUETAS.length;

/** `true` só para inteiro de 1 a 8. */
export function posicaoDeCorValida(valor: unknown): valor is number {
  return (
    typeof valor === "number" &&
    Number.isInteger(valor) &&
    valor >= 1 &&
    valor <= TOTAL_DE_CORES_DO_TIPO
  );
}

/** O hex do tom, ou `null` (sem cor / posição fora da faixa: nenhum ponto). */
export function corDoTipo(posicao: number | null | undefined): string | null {
  return posicaoDeCorValida(posicao) ? (PALETA_DE_ETIQUETAS[posicao - 1] ?? null) : null;
}

/** O nome do tom — é o rótulo acessível: cor nunca é o único portador de sentido. */
export function nomeDaCorDoTipo(posicao: number | null | undefined): string | null {
  const hex = corDoTipo(posicao);
  return hex === null ? null : (NOME_DO_TOM[hex] ?? hex);
}
