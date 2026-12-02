/**
 * Ritmo das prévias de voz, num balde SÓ por organização: a prévia do
 * ElevenLabs (`app/api/v1/ai/voz/preview`) e a das vozes da ligação
 * (`app/api/v1/ai/voz/preview-realtime`) dividem a mesma conta — duas rotas não
 * dobram a torneira.
 *
 * O orçamento limita o GASTO do mês; o rate limit limita o RITMO. Generoso o
 * bastante para "ouvir três ou quatro vozes decidindo", curto o bastante para
 * não virar torneira: a mesma ordem de grandeza do rate limit de troca de logo
 * (`app/api/v1/marca/logo/route.ts`).
 */
export const TETO_DE_PREVIAS_POR_ORGANIZACAO = 10;
export const JANELA_DAS_PREVIAS_SEGUNDOS = 60;

export function chaveDoLimiteDaPrevia(organizationId: string): string {
  return `voz-preview:${organizationId}`;
}
