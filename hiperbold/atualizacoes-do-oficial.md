# Atualizações do oficial (DeskcommCRM)

Controle de até onde o Hiperbold CRM acompanhou o repositório oficial (`melgarafael/DeskcommCRM`, remoto `upstream`). **É aqui que se olha em que versão paramos.**

## Onde paramos

| | |
|---|---|
| **Última versão do oficial analisada e trazida** | **1.142.0** (09/12/2026) |
| **Último PR do oficial analisado** | #5897, commit `16239369fc` |
| **Entrou no Hiperbold CRM** | 2.19.0, em 14/12/2026 (PR #114) |
| **Leva seguinte** | 1.168.0 a 1.175.0: triada em 24/12/2026, espera o OK do Filipe ([`triagem`](planos/2026-12-24-oficial-1.168-a-1.175.md)) |
| **Próxima leva** | 1.143.0 a 1.167.0 (depois de `16239369fc`): triada, porte não iniciado |

"Analisada" não quer dizer que tudo entrou: cada leva é triada, e o que ficou de fora está em "Pendências da 1.142".

## Por que não usar o Git para saber isso

Desde 05/11/2026 as novidades entram **adaptadas, função por função**, e não por merge. O Git só enxerga o último merge de verdade (oficial 1.100, base `f522d7a147`, de 04/11), então `git rev-list origin/main..upstream/main` e `conferir-upstream.sh` exageram o atraso. O atraso real se mede a partir do ponto acima:

```bash
git fetch --multiple origin upstream
PONTO=16239369fc
git rev-list --count --no-merges $PONTO..upstream/main                                  # commits
git log --first-parent --format='%h %cs %s' $PONTO..upstream/main                       # PRs, para a triagem
git diff --name-only --diff-filter=A $PONTO upstream/main -- supabase/migrations | wc -l  # migrations
git show upstream/main:CHANGELOG.md | grep -m1 -E '^## \[[0-9]'                         # versão atual
```

## Histórico das levas

| Versões do oficial | Como entrou | Quando | Onde |
|---|---|---|---|
| até 1.57.0 | merge | 27/09/2026 | `ba92828fdc` |
| 1.58 a 1.100 | merge (o último) | 05/11/2026 | PR #32, versão 2.1.0 |
| 1.101 a 1.130 | adaptado, por fases | triagem em 01/12/2026 | [`funcoes-novas.md`](funcoes-novas.md), fases 1 a 12 |
| 1.131 e 1.132 | adaptado | levantamento em 03/12/2026 | `funcoes-novas.md`, fase 15 |
| depois da 1.132, até 04/12 | adaptado | 03 e 04/12/2026 | `funcoes-novas.md`, fases 16, 17 e 19 |
| 1.133 a 1.142 | adaptado, em 5 lotes (fase 20) | 14/12/2026 | PR #114, versão 2.19.0; complemento #4145 no PR #127, versão 2.24.0 (18/12) |

Triagem da fase 20: 247 PRs. 103 para trazer, 71 em dúvida (decididos lote a lote), 22 já existiam aqui e 51 fora.

## Pendências da 1.142

Fonte: anotações de andamento da fase 20 (09 e 10/12/2026). Conferido com o chat principal em 21/12/2026; os itens de WhatsApp foram comparados com o código da `main` (2.29.2). A decisão das 71 dúvidas não foi consolidada item a item, então a lista pode não estar completa.

| PR do oficial | O que é | Situação anotada |
|---|---|---|
| #5087, "Registrar venda em qualquer negócio" | Venda como registro próprio | Aprovado pelo Filipe em 09/12; **não iniciado**. Sugestão do chat principal: ser o próximo, antes da nova triagem |
| ChatGPT por login (OAuth) | Conectar o ChatGPT ao CRM | Aprovado em 09/12 (só gerente e admin); **não iniciado** |
| #5612 | Mensagem de grupo com dois números da empresa: única por conexão, e não por organização | **Não entrou** (o banco segue com `messages_org_external_id_unique`). Separado: pede auditoria e OK do Filipe para o índice em produção |
| #5695 | Rajada de mensagens não disputa a mesma linha no banco (fila por conversa) | **Não entrou** (tem migration e mexe em `lib/waha/ingest.ts`) |
| #5735 | Vigia de saúde dá a vez a todas as conexões | **Não entrou.** Sem efeito hoje: o limite é de 50 conexões por rodada e a produção tem 17 (21/12/2026) |
| #5528 | A data de mudança de status da conexão só anda quando o status muda | **Não entrou** (`lib/waha/ingest.ts` carimba a cada evento). Pequeno, sem migration |
| #5681 | Nota de voz gravada no celular não chega com silêncio no começo | **Não entrou.** O defeito nasce do filtro `aresample=first_pts=0` (oficial `e14d7970cb`, 19/11), que `lib/messaging/media/voice-transcode.ts` também não tem; avaliar os dois juntos, porque aquele corrige a recusa `131053` |
| #5843 | Checklist no card | Depende do #4726; decisão do Filipe |
| #5884 | Mencionar participantes em grupo | Adiado (35 arquivos) |
| #5746 | Subir planilha na Nova campanha | Decisão de produto |
| #5500, #5743 | Cor por número no rótulo do canal | Decisão visual do design |
| #5628, #5855 | Funil grande mais rápido | Dependem do #4788 e do #4321 |
| #5868, #5898, #5863, #5747, #5744, #5518, #4741 | Card com contato e empresa, prévia da importação, etiquetas do WhatsApp Business, contatos novos por anúncio, trava de repetição na tela, quadro da agenda por tipo, endereço na busca | Dependem de partes que o fork não tem (#5863: #5828; #4741: #3918; #5744: #3851) |
| #5742, #5881, #5885 | Busca ⌘K; "Limpar dados de teste" | Trazidos em parte |
| #5805 | Ressincronizar o webhook social | Fora: depende do Zernio, que não usamos |
| #5638, #5490 | Destino interno em http; escrita de módulo consentida | Fora do lote 1 |

## O que não trazemos

As decisões ficam em [`funcoes-novas.md`](funcoes-novas.md), "Item 5: o que fica de fora": prospecção, conversões, Google Ads e Meta Ads, cobrança e planos do oficial, módulos setoriais e de agência, Telegram, TikTok, chat no site, Status do WhatsApp, Ouvidoria e Outlook. Só mudam por decisão do Filipe.

Meta mensal em valor: o fork já tem a dele, por empresa e por vendedor (conta só negócio ganho). A meta por funil do oficial (segunda parte do #4796, PR #5322) não entra.

## Leva em andamento: 1.143.0 a 1.167.0

Triada em 21/12/2026 pelas 518 notas do CHANGELOG do oficial, até `23c550ebb1`: [`planos/2026-12-21-oficial-1.143-a-1.167.md`](planos/2026-12-21-oficial-1.143-a-1.167.md). O andamento de cada item se marca lá.

| Destino | Itens |
|---|---|
| Correções, fases 1 a 5 | 261 |
| Textos em inglês, fase 6 | 30 |
| Funções novas, fase 7 | 35 |
| Dúvida | 38 |
| Depende de função-base que não temos | 29 |
| Já temos | 6 |
| Fora | 119 |

- A triagem leu as notas, não os diffs: cada item se confere no código na hora do porte (já existe, portar ou não se aplica).
- A fase 1 começa depois da 2.30.1, pelos itens 34, 46, 51, 155, 217, 252, 262, 320, 390, 409, 413, 457, 480, 41 e 21.
- O ponto do topo deste arquivo continua na 1.142.0 até as 38 dúvidas serem decididas e a leva ser publicada.

## Como atualizar este arquivo

1. Ao **triar** uma leva: anotar em "Histórico" as versões, o total de PRs e quantos entram, ficam em dúvida e ficam fora.
2. Ao **publicar** a leva: trocar os quatro campos de "Onde paramos" (versão, último PR e commit, versão do Hiperbold CRM, próxima leva), trocar o `PONTO` dos comandos e esvaziar a fila.
3. PR do oficial que ficou para depois entra em "Pendências", com o motivo; sai quando for trazido ou recusado.
4. Todo commit que traz algo do oficial cita `(oficial #NNNN)` no título.
5. O ponto só avança quando **todos** os PRs até ele foram triados.
