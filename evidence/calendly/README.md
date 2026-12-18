# Módulo Calendly pela tela

**Tipo:** GERADA pela spec `tests/e2e/calendly-reuniao-na-agenda.spec.ts` (Playwright, 1440x1000, fuso America/New_York).

**Contra qual código:** o head da branch `feat/calendly` no dia da execução. Empresa de teste própria, com o recurso ligado, integração `healthy` e contato americano fictício; o aviso entra pelo webhook assinado (HMAC-SHA256) e tudo o mais é lido pela tela.

| Arquivo | O que prova |
|---|---|
| `01-integracao-conectada.png` | Integrações › Calendly mostra "Conectado", a conta e o botão Desconectar. |
| `02-agenda-reuniao-no-dia.png` | A Agenda mostra a reunião de origem Calendly no dia e na hora que o cliente escolheu (15:00). |
| `03-detalhe-veio-do-calendly.png` | O detalhe diz "Veio do Calendly", mostra o link da videochamada e não oferece Cancelar. |
| `04-negocio-com-a-reuniao.png` | O negócio aberto do contato registra "Agendamento marcado". |
| `05-agenda-reuniao-cancelada.png` | Depois do `invitee.canceled`, a reunião sai da grade e aparece na aba "Cancelados" do histórico, sem botões de remarcar ou cancelar. |

**Também provado sem imagem:** assinatura errada, ausente ou fora da janela de 180 s devolve 401 e não grava reunião; a reentrega do mesmo aviso não duplica.
