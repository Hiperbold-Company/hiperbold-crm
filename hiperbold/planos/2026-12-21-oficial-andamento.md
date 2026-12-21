# Oficial 1.143 a 1.167: andamento do porte

Todo turno do porte começa lendo este arquivo. A lista de itens está em [`2026-12-21-oficial-1.143-a-1.167.md`](2026-12-21-oficial-1.143-a-1.167.md); a caixa de cada item se marca lá.

## Regras

- Conferência por fase (só leitura) antes de qualquer executor: já temos, portar ou não se aplica, com prova.
- Executor só depois de a 2.30.1 estar na `main`. No máximo 3 por vez, cada um em worktree própria, com testes dirigidos.
- `lib/waha/ingest.ts` e `supabase/baseline.sql`: um executor por vez. Número de migration quem dá é o chat principal.
- Uma versão por fase: integração, revisor e auditor, CI inteiro, OK do Filipe, deploy e conferência no ar antes da fase seguinte.
- Pedem OK do Filipe: migration em produção, publicação de versão minor, as 38 dúvidas e cada função nova da fase 7 (visual v2, prévia e teste dele).

## Ordem aprovada (21/12/2026)

1. 15 correções urgentes: 34, 46, 51, 155, 217, 252, 262, 320, 390, 409, 413, 457, 480, 41 e 21.
2. "Registrar venda em qualquer negócio" (lugar a reconfirmar: depois, o Filipe pediu as 7 fases em sequência).
3. Restante das fases 1 a 7.

## Situação

| Etapa | Situação |
|---|---|
| 2.30.0 (PR #145) | auditoria liberou; espera os dois testes de banco do CI |
| 2.30.1 (mover sem recarregar) | auditoria segurou; correções em andamento |
| 15 urgentes | conferidas: 13 a portar, 2 já temos (41 e 46); porte espera a 2.30.1 na `main` |
| Fase 1 (restante) | conferência em andamento |
| Fase 2 (restante) | conferida: 34 a portar, 2 já temos, 7 não se aplicam, 1 a decidir (12) |
| Fases 3 a 7 | não iniciadas |

## As 15 urgentes: conferência de 21/12/2026

Já temos: **41** e **46**. A portar, por grupo (um executor por grupo):

| Grupo | Itens | Onde | Migration |
|---|---|---|---|
| A. Envio e pausa | aviso de mensagem `queued` esquecida, 34 e 51 juntos, depois 390 (com os itens 485 a 488), depois 413 | `messages/_handler.ts`, `session-reconciler.ts`, `lib/escalacao`, `lib/atendimento` | 413 |
| B. Turno da IA | 155, 480, 21 (parcial) | `inbound-turn.ts`, `abertura/ritual.ts`, `guardrails/promise` | não |
| C. Fila | 457 | `debounce.ts`, `drain.ts`, `queue.ts` | não |
| D. Webhook da Meta | 409, depois 262 | `lib/channels/meta/ingest.ts` e rota da Meta | 262 |
| E. Campo de mensagem | 252 | `Composer.tsx`, `useSendMessage.ts`, `useCreateNote.ts` | não |
| F. Saúde do WAHA | 320 | cron `channel-health` | não |
| G. Conexão refeita | 217 (por último, risco alto) | `fn_upsert_wa_conversation` | 217 |

- Ordem: 457, 480 e 155; 409; aviso de `queued` com 34 e 51; 390 e 413; 252 e 21; 262; 320; 217. B, C, D (409) e E podem andar em paralelo.
- 34 e 51 não entram sem o aviso de `queued`: sozinhos, trocam mensagem dobrada por mensagem parada e invisível.
- 413, 262 e 217 mexem no baseline: em série.
- Decisão do Filipe: **320** (reiniciar sozinho a conexão WAHA que não entrega, ou só avisar; recomendado só avisar) e **217** (o número refeito herda a IA já liberada, ou volta ao modo de teste).
- Conferir se o D-250 já pode ser fechado: `lib/escalacao/retomada.ts` grava só a própria chave desde a 1267.

## Fase 2: conferência de 21/12/2026

Já temos: 199 e 386. Não se aplica: 249, 382, 395, 479, 491, 500 e 518. A portar, um executor por grupo:

| Grupo | Itens |
|---|---|
| A. Núcleo do turno, em série | 361, 229 com 221, 291, 234, 323, 122 com 177, 324, 503, 452, depois 366 e 383 |
| B. Fronteira e rascunho | 391 (migration), 394 |
| C. Avisos e cartões de caso, em série | 319, 248, 347 |
| D. Telas do agente | 128, 52, 414 (sem a coluna de custo), 469 |
| E. MCP | 399 com 415 (passa pelo auditor), 159 |
| F. Soltos | 49, 95, 143, 365, 403, 410, 516 |
| G. Banco e métricas | 227 e 385 (migrations, prioridade baixa) |

- 383: a fatia de uma linha (tirar `crm_update_lead` de `entrega-de-capacidade.ts`) vale sozinha; o resto só se algum cliente usa o Operador (medir na produção).
- 12: mostrar só tokens no teste do agente, nunca custo em dólar ao cliente.
- 503, 122, 177, 394, 234, 324 e 399 dependem de peças da 1.142 que não temos (#4590, #4664, #4665, #5239, entre outras): conferir antes se ficaram de fora por decisão.
- B e G mexem no baseline: em série. `lib/i18n/dicionario.ts` é comum: juntar no fim.
