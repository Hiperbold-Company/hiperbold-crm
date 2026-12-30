/**
 * O banco recusou a mensagem COM ARQUIVO (23514, a posse da mídia em `messages`):
 * nada foi gravado nem enviado, e repetir dá no mesmo. Volta como `unavailable`
 * (nunca `blocked`, que é opt-out e cancela os follow-ups) e é também o
 * `last_error` da linha do ledger, que fica `failed`. Módulo sem dependência,
 * como `motivo-pessoa-assumiu.ts`.
 */
export const MOTIVO_ARQUIVO_RECUSADO = 'arquivo_recusado_pelo_banco';
