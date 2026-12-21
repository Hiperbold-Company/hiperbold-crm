# Oficial 1.143 a 1.167: andamento do porte

Todo turno do porte começa lendo este arquivo. A lista de itens está em [`2026-12-21-oficial-1.143-a-1.167.md`](2026-12-21-oficial-1.143-a-1.167.md); a caixa de cada item se marca lá.

## Regras

- Conferência por fase (só leitura) antes de qualquer executor: já temos, portar ou não se aplica, com prova.
- Desde 21/12/2026, 20h45, por pedido do Filipe: várias frentes em paralelo, separadas por arquivo (tabela "Frentes"). Regras comuns e fila dos comandos pesados em `~/temp/2026-12-21/oficial/COMUM.md`; relatórios em `~/temp/2026-12-21/oficial/entrega/`.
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
| 2.30.0 (PR #145) | **no ar em 21/12/2026, 18h06**; conferida (`/` 200, `/app` 307, versão, mensagens fluindo) |
| 2.30.1 (funil grande, PR #146) | **no ar em 21/12/2026, 20h20**; conferida (`/` 200, `/app` 307, ASSOCIADOS com 1.612 em aberto, busca de Tenants) |
| 15 urgentes | conferidas: 13 a portar, 2 já temos (41 e 46). Porte começou em 21/12: branch de integração `lote/oficial-urgentes` (já com o acabamento dos prints); 1ª leva: `oficial/u-fila` (457) pronta e provada em banco (244cb515fc); `oficial/u-turno` (155, 480, 21) e `oficial/u-meta` (409, ampliada para UAZAPI, Instagram e Messenger) em andamento |
| Fase 1 (restante) | conferida: 50 a portar, 3 já temos, 5 não se aplicam, 1 incerto (364) |
| Fase 2 (restante) | conferida: 34 a portar, 2 já temos, 7 não se aplicam, 1 a decidir (12) |
| Fase 4 | conferida: 39 a portar, 3 já temos, 6 não se aplicam, 2 incertos (60, 168) |
| Fase 3 | conferida: 25 a portar, 3 já temos, 4 não se aplicam |
| Fase 5 | conferida: 48 a portar, 2 já temos, 10 não se aplicam, 1 incerto (67) |
| Fase 7 | conferida: 21 valem (18 entregas), 5 já temos, 9 não valem |
| Fase 6 | conferida: 7 a portar, 10 já temos, 13 não se aplicam hoje |
| 38 dúvidas | 4 a portar (100, 387, 388, 401), 2 já temos, 19 não se aplicam, 13 a decidir |

## Frentes abertas em 21/12/2026 (integrar em trens, nunca tudo de uma vez)

| Frente | Branch | Itens | Migrations reservadas |
|---|---|---|---|
| fila | `oficial/u-fila` | 457: pronta, em banco | - |
| turno 1 | `oficial/u-turno` | 155, 480, 21: pronta, `test:db` completo rodando | - |
| meta | `oficial/u-meta` | 409, mais UAZAPI, Zernio, Instagram | 262 = 1273 (depois) |
| turno 2 | `oficial/p-turno` | fase 2 A, 490 | - |
| envio | `oficial/p-envio` | queued, 34, 51, 390, 485-488, 413, 355, 363, 464, 489, 492, 143 | 1274 |
| composer | `oficial/p-composer` | 252, 300, 250, 501 | - |
| inbox | `oficial/p-inbox` | 204, 389, 31, 68, 142, 368, 424, 32, 515, 153 | - |
| avulsos1 | `oficial/p-avulsos1` | fase 1 G e H, 227, 385 | 1276-1279, 1282, 1283 |
| funil | `oficial/p-funil` | fase 4 A, B, C, D, 11, 433, 26, 218 | - |
| agenda-produtos | `oficial/p-agenda-produtos` | fase 4 F, H, I, J, 475 | - |
| migrations4 | `oficial/p-migrations4` | 443, 169, 263, 50, 33, 499, 84, 2, 438 | 1285-1292 |
| lgpd | `oficial/p-lgpd` | fase 5 B, C, D, 100 | 1294, 1295, 1299 |
| admin | `oficial/p-admin` | fase 5 F, G, J, L | - |
| conversoes | `oficial/p-conversoes` | fase 5 E, H, I, M, N | 1296-1298 |
| next | `oficial/p-next` | 72, versão própria | - |
| automações (chat) | `oficial/p-automacoes` | fase 3 | 1284 |
| agentes (chat) | `oficial/p-agentes` | fase 2 B, D, E, F, 12 | 1281 |
| design (chat) | sem código | desenho v2 da fase 7 | - |

Carimbo da migration N: `202612221` + (N - 1273 + 200, em 3 dígitos) + `00`. Livres: 1275 (217), 1280 (407), 1293, 1300 em diante. Depois das frentes: 262, 217, fase 1 D (canais), 319, 248, 347, 253, 60, 364, fase 6 (tradução, por último), fase 7.
Trava: a mudança da UAZAPI (responder erro na falha) só publica com prova de como ela reage a 5xx.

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

## Fase 1: conferência de 21/12/2026

Já temos: 203, 305 e 483. Não se aplica: 264, 292, 357, 359 e 408. Incerto: 364 (medir a 768 px). A portar, um executor por grupo, sem arquivo repetido entre grupos:

| Grupo | Itens |
|---|---|
| A. `Composer.tsx` | 250, 300, 501 (com o 252 das urgentes) |
| B. Inbox | 31, 68, 142, 368, 389 (auditor), 424 |
| C. Inbox isolados | 32, 204, 515 |
| D. Canais, WAHA e envio, nesta ordem | 201, 200, 205, 207, 63, 220, 384, 470, 406, 488, 454 com 321, 407, 481, 348, 398 |
| E. Escalação e fila (junto do 390, 155 e 480) | 355, 485, 486, 487, 490, 363, 464 |
| F. `drain.ts` | 489, 492 |
| G. Rodízio e distribuição | 360, 439, 442, 436, 125 |
| H. Avulsos | 77, 138 (auditor), 259, 261, 358, 405, 417, 453 |

- Prioridade alta: 201, 204, 300, 355, 406, 407, 436, 454 com 321, 486, 487, 488, 489, 490, 492.
- Migrations: 125, 261, 358, 360 com 439 e 442 (uma só) e 407. Em série, um dono só.
- Dependem dos PRs pendentes da 1.142: 407 e 348 (#5528; o 407 também #5735 e #4875), 454 (#5681), 200, 205 e 207 (#5612, #5695, #5528), 481 e 398 (#3895).
- 359: o caso oficial não existe aqui, mas `lib/escalacao/handoff-tecnico.ts` regrava o metadata inteiro: tratar com o 490.
- 292: assumir e devolver sem escrever deixa a última mensagem do cliente sem resposta; é decisão de produto.

## Uso real na produção (21/12/2026, só leitura)

- Conexões ativas: 11 UAZAPI, 3 API oficial da Meta, 3 redes sociais e **nenhuma WAHA**. Os itens que só valem para WAHA (51, 320, 63, 77, 200, 205, 207, 384, 470, 348, 481 e 398) vão para o fim da fila. Não saem do plano, porque o WAHA continua visível aos clientes.
- Nenhuma empresa usa a devolução ao rodízio por falta de resposta (`unanswered_return_minutes`): 360, 439 e 442 também vão para o fim.

## Defeito vivo achado na conferência: quadro corta em 1.000 negócios

A API do banco devolve no máximo 1.000 linhas por leitura (medido na produção em 21/12/2026), e `app/api/v1/pipelines/[id]/board/route.ts` lê os negócios, as tarefas e os anexos sem paginar. Na CBEXS, o funil ASSOCIADOS tem 1.729 negócios (1.611 fora de Ganho e Perdido) e o FUTURO 2027 tem 1.032 (400 fora). O oficial já lia em páginas na 1.142 (`lib/supabase/pagina.ts`). Entra na 2.30.1.

## Fase 4: conferência de 21/12/2026

Já temos: 306, 337 e 498. Não se aplica: 59, 260, 311, 341, 343 e 431. Incertos: 60 (medir a 768 px, com o 364) e 168 (uso real). A portar, um executor por grupo:

| Grupo | Itens, na ordem |
|---|---|
| A. Radar e reativação | 272, 316, 175, 47, 33 (o 33 depois do 50) |
| B. Quadro e tela do funil | 303, 465, 141, 60 |
| C. Atalhos do cartão | 130, 106 |
| D. Tarefas | 277 com 336, 282 |
| E. Lembretes | 11, 475 (auditor) |
| F. Telas da agenda | 333, 339, 295, 508, 233 |
| H. Contatos | 296 (auditor, com a trava `primary_phone_has_extras`), 411, 253 |
| I. Produtos | 42, 43, 309, 40 com 206 e 511 |
| J. IA | 274 |
| K. Migrations, em série | 443 (auditor), 169, 263, 50, 499, 84 (auditor), 2, 438, 393 |

- Alta: 443, 274, 169, 42, 43, 206, 511, 272, 84, 465, 303 e 296. O 84 e o 465 perdem urgência se não houver contato pessoal na produção: medir.
- 499 depois do 175; 84 depois do grupo B; 47 e 50 mexem no fechamento do negócio (conferir com o "Registrar venda").
- Decisões de produto: 168 (recomendado não trazer sem uso real) e 393 (junto do 372, da fase 7).

## Fase 3: conferência de 21/12/2026

Já temos: 228, 476 e 510. Não se aplica: 147, 254, 275 e 362 (reavaliar o 362 ao portar o 443). A portar, um executor por grupo:

| Grupo | Itens, na ordem |
|---|---|
| A. Motor de follow-up | 146 (migration), 482 com 505, 236 (só a fatia da janela) |
| B. Regras antigas | 37, #5099, 370, 367, 127 com 61, 212 |
| C. Campanhas | 193 com 149, 334, 25, 24 |
| D. Painel da conversa | 418 |
| E. Agenda (auditor) | 331 |
| F. Editor de fluxos | 62 |
| G. Regras: tela e formulário | 13, 14, 432 |
| H. Soltos | 506, 144, 298 com 430 |

- Alta: 418, 331, 146, 482 com 505, 37 e 193.
- 146: não copiar a função do oficial; a nossa `fn_followup_patch` grava `vars` (0986).
- Visual v2: 24, 62, 193 e 212. Decisões de produto: 212 e 24.
- Achado à parte: `app/app/campaigns/settings/_client.tsx` não trata a recusa ao salvar texto ou excluir telefone.

## Fase 5: conferência de 21/12/2026

Nenhuma falha explorável por anônimo nem entre empresas foi achada na leitura. Já temos: 74 e 444. Não se aplica: 6, 22, 87, 308, 318, 456, 494, 504, 507 e 509 (o 456 volta a valer com o "Registrar venda"). Incerto: 67. A portar, um executor por grupo:

| Grupo | Itens |
|---|---|
| A. Next 16.5.2 | 72 (primeiro da fase) |
| B. LGPD, listas e prazo | 86 com 151, 20, 7, 19, 451, 466 |
| C. LGPD, pedido e cópia (auditor, depois do B) | 79, 123, 23, 17, 15 |
| D. Anonimização | 440 |
| E. Nuvemshop | 105, 83, 70 |
| F. Saída e administração (auditor) | 179, 445, 446 |
| G. Senha (auditor) | 380 com 350, 467 |
| H. Conversões | 171, 235, 402, 423, 273 com 58, 471 e 472 |
| I. Relatórios | 276, 208, 36, 304 |
| J. Admin | 176, 184, 416, 463 |
| K. Menu e tempo real | 433 com 26, 218 (mexe em `useBoard.ts`) |
| L. Soltos | 152, 202, 35 (sem o redirecionamento do oficial), 351 |
| M. Idioma | 189 |
| N. Índice | 377 |

- Alta: 72, 79, 123, 171 e 176.
- Migrations em série: 440, 23, 105, 83 e 377; se aprovados, 423, 471 e 472.
- Decisões do Filipe: 380 e 350 (senha de 12 caracteres), 23 e 15 (recusar pedido LGPD com motivo), 74 (apagar o token ao desinstalar a loja), 472 (guardar IP do visitante), 423.

## Fase 7: conferência de 21/12/2026

Já temos: 55, 98, 112, 163 (em parte) e 495. Não valem: 54, 56, 81, 90, 117, 287, 288, 372 e 397. Valem, em ordem de valor por esforço: 161, 53, 425, 188, 57, 137, 447, 99 (auditor), 216, 426 (auditor), 312, 240, 396 (auditor, risco alto), 375, SMS (211, 190, 185 e 157, auditor), 160, 374 e 422 (auditor).

- Em série, por causa do `InboxLayout.tsx`: 53 com 425, 137, 57 com 375, 312 com 240.
- Migrations, partindo da nossa última definição: 216, 426, 396, 375, 211 e 374.
- 396 não se copia: a nossa regra de leitura continuaria valendo ao lado da do oficial e a restrição não teria efeito.
- Sobra do 98: renovar a inscrição de notificação quando o navegador a troca (`pushsubscriptionchange` em `public/notify-sw.js`).
- Correção do plano: Propostas existe no fork (`app/app/proposals`, `lib/propostas`), atrás de duas chaves. Os 13 itens dela precisam ser conferidos.
- Decisões do Filipe: 240 (follow-up, automação ou os dois), 396 (esconder contatos entre vendedores), SMS (quando entra), 287 (setores).

## Fase 6 e dúvidas: conferência de 21/12/2026

**Fase 6.** A portar: 5, 48, 194, 293, 458, 459 e 462. Já temos: 85, 114, 196, 198, 219, 251, 266, 267, 269 e 329. Um executor só, por causa do dicionário. Entram também, fora dos 30 itens: as cerca de 176 frases de erro de rota e 46 avisos de tela sem inglês, os números no formato brasileiro fixo, e uma cerca que cobre inglês como já cobre espanhol.

**Dúvidas a portar:** 100 (fase 5, migration e auditor: prazo de guarda de telefone e trecho de mensagem nos eventos internos), 387 e 388 (fase 6), 401 (fase 7, migration e auditor: foto do perfil). Já temos: 92 e 246.

**Decisões do Filipe, com a recomendação:**
- 153: mostrar o botão Assumir em conversa que já é de um colega. Recomendado sim.
- 215 e 232: "Li e aceito" o risco antes do QR Code. Recomendado sim.
- 131: respostas rápidas prontas no fim do cadastro. Recomendado sim, sem pressa.
- 241 e 371: vagas por dia na agenda e fornecedor no rodízio. Recomendado não, até alguém pedir.
- 69, 223, 154, 474, 164, 165 e 166: visual. Passar ao design v2, sem copiar.

**Correção achada à parte (fase 4):** listas que cortam sem avisar: Propostas em 500, importações em 50, Empresas e Pessoas em 50 a 100.
**Decisão técnica:** a versão 13 da biblioteca do editor de fluxos (162) não entra: sem ganho para o cliente e exige retestar o editor.

## Decisões do Filipe (21/12/2026): seguir todas as recomendações

- **153:** mostrar o botão Assumir também em conversa que já é de um colega.
- **215 e 232:** "Li e aceito" o risco antes do QR Code, com registro.
- **131:** respostas rápidas prontas no fim do cadastro, sem pressa.
- **396** (esconder contatos entre vendedores): só quando um cliente pedir.
- **240** (vários cartões num follow-up): por último, com limite por dia.
- **SMS:** depois das 7 fases.
- **380 e 350:** senha de 12 caracteres em contas novas e trocas; quem já tem conta continua entrando.
- **23:** recusar pedido LGPD com motivo.
- **Não trazer agora:** 241, 371 e 287.

Sem decisão própria ainda: 15 (avisar o titular por e-mail), 74 (apagar o token ao desinstalar a loja), 472, 423, 212, 320 e 217.
