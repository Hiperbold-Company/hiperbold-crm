/**
 * A MARCA da criação de negócio PELA TELA, em `event_log.metadata.via` do
 * `lead.created` (revisão do lote 1, oficial #5503).
 *
 * O gatilho de follow-up "Etapa do funil" só inscreve um negócio que NASCEU na
 * etapa quando uma pessoa o criou pela tela. Criação por token de API, n8n,
 * webhook de entrada (fonte de captação), MCP, automação, prospecção e
 * importação não levam esta marca e não inscrevem — o mesmo de antes do porte.
 *
 * Quem grava é o SERVIDOR, a partir do tipo de autenticação da requisição
 * (sessão por cookie com ator `user`, em `app/api/v1/leads/route.ts`), nunca um
 * campo do corpo: um cliente com token poderia mandar `via: "tela"` e
 * disparar proativo em massa.
 */
export const ORIGEM_DA_TELA = "tela";

/**
 * O `metadata.via` do `lead.created`. Planilha vence (é também uma pessoa, mas
 * em lote); a tela só vale com ator `user` — um token que chegasse aqui com
 * `via_tela` continuaria sem a marca.
 */
export function viaDoNascimento(
  input: { via_planilha?: boolean; via_tela?: boolean },
  tipoDoAtor: string,
  origemDaPlanilha: string,
): string | null {
  if (input.via_planilha) return origemDaPlanilha;
  if (input.via_tela === true && tipoDoAtor === "user") return ORIGEM_DA_TELA;
  return null;
}
