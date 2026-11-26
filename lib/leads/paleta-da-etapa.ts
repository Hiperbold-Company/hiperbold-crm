/**
 * A PALETA DAS ETAPAS DO FUNIL e a régua da alça de arrastar (redesign, onda 7).
 *
 * A cor é DADO gravado em `crm_stages.color` (`#RRGGBB`, ver `stage-cor.ts`), e
 * por isso a paleta é constante TS com o hex, não token de CSS: o Kanban pinta a
 * coluna com o valor do banco. Os seis tons são os do protótipo v49 da tela
 * Etapas do funil, cada um com nome para o `aria-label` da bolinha.
 *
 * Cor gravada FORA da paleta (pela API, pelo MCP, por clone antigo) não marca
 * bolinha nenhuma e não é sobrescrita: a tela só grava quando alguém escolhe.
 */
export const CORES_DA_ETAPA: ReadonlyArray<{ nome: string; hex: string }> = [
  { nome: "Azul", hex: "#0139b0" },
  { nome: "Verde", hex: "#2f7d6d" },
  { nome: "Marrom", hex: "#9a5b2e" },
  { nome: "Roxo", hex: "#7b5bad" },
  { nome: "Amarelo", hex: "#b07a2b" },
  { nome: "Vermelho", hex: "#a94a3c" },
];

/** A cor gravada é este tom da paleta? Compara sem caixa: a coluna tolera as duas. */
export function mesmaCor(gravada: string | null | undefined, hex: string): boolean {
  return typeof gravada === "string" && gravada.toLowerCase() === hex.toLowerCase();
}

/**
 * O `depois_de` do PATCH quando a etapa `deId` é solta sobre a linha `paraId`.
 *
 * A etapa ocupa o LUGAR do alvo: descendo, fica depois dele (o vizinho da
 * esquerda é o próprio alvo); subindo, fica antes dele (o vizinho da esquerda é
 * quem estava antes do alvo, ou `null` se o alvo era a primeira coluna). É o
 * mesmo contrato das setas (`vizinhoAoMover`): mover uma casa pela alça ou pela
 * seta manda o mesmo pedido.
 *
 * `undefined` = nada a fazer (soltou sobre si mesma ou id desconhecido).
 */
export function depoisDeAoArrastar(
  etapas: ReadonlyArray<{ id: string }>,
  deId: string,
  paraId: string,
): string | null | undefined {
  const de = etapas.findIndex((e) => e.id === deId);
  const para = etapas.findIndex((e) => e.id === paraId);
  if (de < 0 || para < 0 || de === para) return undefined;
  if (para > de) return etapas[para]!.id;
  return etapas[para - 1]?.id ?? null;
}
