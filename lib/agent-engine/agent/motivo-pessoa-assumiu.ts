/**
 * O motivo do envio da IA recusado porque uma pessoa assumiu a conversa.
 *
 * Volta como `unavailable` (nunca `blocked`, que é opt-out e cancela os
 * follow-ups) — do turno (`pessoaAssumiuDuranteOTurno`) e da borda
 * (`sendTurnMessage`, guarda `iaVetadaNoEnvio`). Módulo próprio, sem
 * dependência nenhuma, para o adapter do canal, o aviso de escalação, o
 * follow-up e o turno lerem o MESMO valor sem importar uns aos outros.
 */
export const MOTIVO_PESSOA_ASSUMIU_A_CONVERSA = 'pessoa_assumiu_a_conversa';
