#!/bin/sh
# Entrypoint do deskcomm-scheduler: escreve o crontab e entrega o PID 1 ao crond.
#
# Por que gerar em runtime em vez de assar o arquivo na imagem: o INTERNAL_SECRET
# só existe no .env do cliente, e o busybox crond não expande variáveis dentro da
# linha do cron. Então a expansão acontece aqui, uma vez, no start.
#
# O que MUDOU em relação ao `command:` inline do compose: não há mais
# `apk add --no-cache curl tzdata` a cada start. curl e tzdata vêm na imagem. O
# cron do cliente deixa de depender de a VPS ter internet e de o mirror do Alpine
# estar de pé no momento de um restart — que é justamente o momento em que a
# máquina está se recuperando de alguma coisa.
set -eu

if [ -z "${INTERNAL_SECRET:-}" ]; then
  echo "scheduler: INTERNAL_SECRET vazio — os crons responderiam 401 em silêncio." >&2
  echo "scheduler: confira a chave no .env e suba de novo." >&2
  exit 1
fi

# Constante, não configuração: `app` é o nome do serviço na rede interna do
# compose, e o scheduler não fala com mais nada. A primeira versão disto lia um
# `SCHEDULER_APP_ORIGIN` que o compose nunca repassava e nenhum template
# documentava — controle decorativo, que é pior que controle nenhum: quem o
# encontrasse no código o definiria no `.env` e não veria efeito.
APP_ORIGIN="http://app:3000"

# O SEGREDO NÃO VAI NA LINHA DO CRON. A versão anterior o escrevia dentro do
# `curl -H 'Authorization: Bearer ...'` de cada linha, e a linha de comando de um
# processo é pública para quem lista processos no contêiner (`ps`, /proc): o
# INTERNAL_SECRET aparecia por alguns segundos a cada minuto, em cada rota
# (D-135). Agora ele vive só num arquivo 0600 com o cabeçalho pronto, que o
# `curl -H @arquivo` lê (via bate-cron.sh). Como é um arquivo e não texto
# reavaliado por `/bin/sh -c`, `$`, crase e aspas no valor passam literais,
# sem a interpolação que antes executava comando (medido com segredo hostil).
#
# Quebra de linha no segredo injetaria cabeçalho: recusa.
QUEBRA_DE_LINHA="
"
RETORNO_DE_CARRO="$(printf '\r')"
case "$INTERNAL_SECRET" in
  *"$QUEBRA_DE_LINHA"* | *"$RETORNO_DE_CARRO"*)
    echo "scheduler: INTERNAL_SECRET contém quebra de linha, recusado." >&2
    exit 1
    ;;
esac

ARQUIVO_DO_CABECALHO="${SCHEDULER_AUTH_FILE:-/etc/scheduler/auth.header}"
BATE="${BATE_CRON_PATH:-/usr/local/bin/bate-cron.sh}"
mkdir -p "$(dirname "$ARQUIVO_DO_CABECALHO")"
( umask 077; printf 'Authorization: Bearer %s\n' "$INTERNAL_SECRET" > "$ARQUIVO_DO_CABECALHO" )
chmod 600 "$ARQUIVO_DO_CABECALHO"

# minuto|timeout|caminho — uma linha por cron. O caminho vai COMPLETO de
# propósito: o literal `api/v1/cron/<rota>` é o contrato que
# tests/unit/cron-routes-scheduled.test.ts (e mais dois) leem por grep — esse
# teste compara a lista com o diretório app/api/v1/cron, e rota criada sem
# agendamento reprova o CI.
# A agenda do Google entra com DUAS cadências, e elas são diferentes de propósito.
#
# RENOVAÇÃO a cada 10 min: o access_token do Google expira em cerca de 1h, e a
# rodada só renova quem está a menos de 15 min do vencimento. Dez minutos deixa
# pelo menos uma tentativa de folga dentro da janela — a 15 min, um tick atrasado
# já deixaria o token vencer. É barata: só toca conexão perto de expirar, e
# rodada vazia não audita.
#
# SYNC a cada minuto. Uma página incompleta deixa o próximo passo imediatamente
# elegível no banco; esse cron frequente drena a paginação sem esperar 15 min por
# página. Calendários sem trabalho continuam espaçados pela própria RPC, que
# agenda a próxima leitura em 15 min após concluir. A renovação permanece a cada
# 10 min: ela tem outro custo e outro prazo.
#
# ⚠️ E o comentário fica AQUI, fora da string: dentro de CRONS= ele não seria
# comentário, seria DADO — e crase em prosa dentro de aspas duplas o shell
# EXECUTA. Foi o que quebrou o entrypoint na primeira tentativa desta linha.
#
# A DEVOLUÇÃO AO RODÍZIO (issue #2985) entra na MESMA cadência do irmão
# `handoff-devolucao`, 5 em 5 minutos, pelo mesmo motivo: o piso do prazo é
# 5 min e uma varredura por minuto seriam 60 varreduras/h em toda instalação
# para um prazo que a maioria deixa em dezenas de minutos.
CRONS="
* * * * *|240|api/v1/cron/prospecting
* * * * *|25|api/v1/cron/agent-dispatcher
* * * * *|25|api/v1/cron/followup-flow-worker
* * * * *|45|api/v1/cron/event-log-drain
* * * * *|25|api/v1/cron/routing-worker
*/5 * * * *|25|api/v1/cron/recover-stuck-messages
# Módulo opcional (cadências de e-mail): sem o módulo instalado, o piso ocioso sai sem tocar nas tabelas dele.
* * * * *|55|api/v1/cron/cadencia-worker
# Módulo opcional (catálogo por feed, migration 1140): de 2 em 2 horas, no minuto 25. A revenda
# publica o estoque num feed JSON/CSV e o catálogo acompanha sem ninguém clicar. Sem o módulo
# instalado, o piso ocioso (catalogo_do_feed) faz a batida sair antes de qualquer leitura.
25 */2 * * *|120|api/v1/cron/catalog-feed-sync
# Módulo opcional (catálogo do WhatsApp, migration 1320): de hora em hora, no minuto 40. A loja
# cadastra no WhatsApp Business e o catálogo acompanha. Sem o módulo instalado, o piso ocioso
# (catalogo_do_whatsapp) faz a batida sair antes de qualquer leitura.
40 * * * *|120|api/v1/cron/catalog-whatsapp-sync
* * * * *|50|api/v1/cron/mensagens-agendadas
*/5 * * * *|25|api/v1/cron/recover-stuck-calls
* * * * *|25|api/v1/cron/proposta-travada
* * * * *|45|api/v1/cron/webhook-replay
*/5 * * * *|25|api/v1/cron/storage-redaction?limit=50
*/5 * * * *|25|api/v1/cron/snooze-watcher
*/5 * * * *|60|api/v1/cron/handoff-devolucao
*/5 * * * *|60|api/v1/cron/rodizio-devolucao
# A CAMPANHA. Minuto a minuto, e a rodada manda no máximo uma mensagem por
# número: é o cron que dá a cadência base, e o ritmo da campanha e do canal
# (channel_knobs + pacing_ledger) só sabem torná-la mais lenta.
* * * * *|45|api/v1/cron/campaign-worker
# O PROCESSADOR DE EVENTOS DO ASAAS (F5, Tarefa 13, decisão 20). Minuto a
# minuto porque o evento confirma dinheiro ou contrato: uma cadência mais
# lenta atrasaria a liberação de acesso de quem já pagou. Timeout de 45s
# (igual à campanha, acima): o orçamento interno do processador
# (lib/billing/asaas/processar-eventos.ts) já para perto de 30s mesmo com
# eventos sobrando (o lease de 5 min garante que nada se perde entre
# rodadas). Sem ASAAS_ENABLED a rodada não reserva nada e é barata.
* * * * *|45|api/v1/cron/processar-eventos-asaas
*/5 * * * *|60|api/v1/cron/webhook-log-retention
# OAuth por contato dos servidores MCP do agente (migration 9095): revoga no
# terceiro o acesso cuja conversa encerrou (ou cujo contato foi anonimizado).
*/5 * * * *|60|api/v1/cron/mcp-oauth-revogacao
*/5 * * * *|45|api/v1/cron/channel-health
# O PAREAMENTO POR QR CODE que ficou pela metade (cliente leu o QR e fechou a aba, ou desistiu): conclui o que
# conectou e apaga no servidor o que não conectou em 30 minutos, liberando a vaga do plano. A cada 5 minutos,
# varredura curta (sem pendência é uma consulta ao banco). Sem o recurso configurado, a rodada não acha nada.
*/5 * * * *|60|api/v1/cron/pareamento-qr-limpeza
# A JANELA DE MANUTENÇÃO (#2388). Minuto a minuto porque o que ela decide é a
# borda de um horário ESCOLHIDO POR UMA PESSOA: perder a abertura ou a retomada
# por causa de uma varredura a cada 5 minutos seria o defeito inteiro. Barata:
# só lê as duas linhas vivas da agenda, e quem não tem janela não é escrito.
# Quando escreve, escreve pela MESMA peça da pausa manual — não existe estado
# paralelo.
* * * * *|25|api/v1/cron/channel-pause-scheduler
*/10 * * * *|60|api/v1/cron/contact-avatars
*/10 * * * *|60|api/v1/cron/agenda-google-refresh
* * * * *|90|api/v1/cron/agenda-google-sync
# A IDA. Cadência mais curta que a volta de propósito: quem marcou pela tela
# espera ver o compromisso no celular dele em minutos, e a ida é barata (só
# manda o que mudou). A volta é cara — varre calendário inteiro — e por isso
# roda a cada 15.
*/5 * * * *|60|api/v1/cron/agenda-google-push
# O LEMBRETE. A cada 5 minutos porque a antecedência é escolhida pelo dono no
# tipo de agendamento; uma varredura mais lenta transformaria avisar 30 minutos
# antes em avisar entre 30 e 45 minutos antes. Barato: só olha compromisso
# confirmado, futuro e ainda não avisado.
*/5 * * * *|45|api/v1/cron/agenda-reminder
# A TAREFA VENCEU (0980). De minuto em minuto porque o aviso é na hora: quem
# marcou ligar às 10h precisa do push às 10h, não às 10h14. Barato: uma consulta
# num índice parcial das tarefas abertas com prazo; quem não tem nada vencendo não
# gera evento nem auditoria.
* * * * *|45|api/v1/cron/tarefas-vencidas
# O LEMBRETE DE TAREFA. A cada 5 minutos porque a antecedência é escolhida
# pela PESSOA (15 min, 1 h que é o padrão, ou 1 dia): uma varredura mais lenta
# transformaria avisar 15 minutos antes em avisar até 20. Barato: só tarefa
# com prazo na janela, com responsável, e que ainda não virou item da Central.
*/5 * * * *|45|api/v1/cron/task-reminder
# A TAREFA QUE SE REPETE (migration 1055). A cada 10 minutos cria a próxima
# ocorrência de cada série que ficou sem uma futura, no fuso da organização. A
# conclusão já cria a próxima na hora; esta rodada cobre quem não concluiu. O
# índice único (série, prazo) impede duas para o mesmo horário. Barato: só lê
# séries ligadas de organizações ativas sem ocorrência futura.
*/10 * * * *|60|api/v1/cron/task-recurrence
*/15 * * * *|45|api/v1/cron/agenda-expira-pendentes
*/15 * * * *|60|api/v1/cron/risk-watcher
# O CASO PARADO. De hora em hora, e não a cada 5 minutos: o prazo é de 24h, e
# uma varredura mais frequente só gastaria consulta para descobrir o mesmo nada.
7 * * * *|60|api/v1/cron/case-stale-watcher
# A DEMANDA RESPONDIDA FECHA SOZINHA. De hora em hora: o prazo é de 24 h sem o
# cliente escrever depois da resposta da equipe, e uma hora de folga não muda o
# desfecho. A rota anda em lotes e para em 40 s, abaixo do -m 60.
19 * * * *|60|api/v1/cron/demandas-fecha-sozinha
*/30 * * * *|60|api/v1/cron/contact-phones
# O NOME DA AGENDA. O webhook não traz o nome salvo no celular; esta varredura
# pergunta ao canal e preenche a ficha. Dez em dez minutos porque quem acabou
# de conectar o número está olhando a inbox agora. Lote de 5 e prazo de 45 s
# dentro da rota: o pior caso cabe nos 60 s com folga.
*/10 * * * *|60|api/v1/cron/contact-names
# O HISTÓRICO DO WHATSAPP (#999). A cada minuto: a importação anda em rodadas
# curtas (3 conversas OU 300 mensagens OU 20 chamadas ao canal) e quem pediu
# está olhando o andamento. Barato quando não há importação rodando: uma
# leitura e nada mais. A rota trava cada importação antes de rodar, então uma
# rodada lenta que passe do minuto não roda em dobro. O -m (60) fica acima do
# prazo da chamada (45 s, lib/channels/historico/prazo.ts) com folga para o
# banco; tests/unit/historico-cron.test.ts recusa se os dois se aproximarem.
* * * * *|60|api/v1/cron/historico-import
# O HISTÓRICO DO APP WHATSAPP BUSINESS (coexistência, D-172). A cada minuto: a Meta
# entrega o histórico em lotes logo depois da conexão, a rota do webhook só os
# guarda, e quem conectou está esperando as conversas aparecerem. Barato sem lote
# pendente (uma leitura no índice parcial). Prazo de 40 s dentro da rota.
* * * * *|60|api/v1/cron/meta-history-import
17 * * * *|60|api/v1/cron/contact-proposals-watcher
23 * * * *|60|api/v1/cron/followup-sem-agente
# O ANIVERSÁRIO. De hora em hora, e não uma vez ao dia, porque quem decide o
# momento é o relógio de parede de CADA organização: a rodada só age naquela
# cujo fuso marca a hora de parabenizar. Uma varredura diária em UTC felicitaria
# no dia errado metade do mundo e de madrugada boa parte do resto. Barato: quem
# não configurou a automação não chega a ser varrido.
7 * * * *|60|api/v1/cron/contact-birthdays
# O RESUMO DAS 7H DO AVISO DE AGENDAMENTO (0707). De dez em dez minutos pelo
# mesmo motivo do aniversário — a hora é a do relógio de CADA organização —, e
# mais curto porque a janela é 7h–10h: se o número estiver parado às 7h, o
# resumo sai assim que ele voltar. Quem não ligou o aviso não chega a ser varrido.
*/10 * * * *|60|api/v1/cron/agenda-resumo-do-dia
# A DATA DO FUNIL (#989). Mesma cadência e mesmo motivo do aniversário: de hora
# em hora, e quem decide o momento é o relógio de parede de CADA organização —
# a rodada só age naquela que marca a hora da varredura. Minuto diferente do
# aniversário para as duas não disputarem a mesma batida num self-host pequeno.
23 * * * *|60|api/v1/cron/lead-date-field-due
# #1540 — silêncio e etapa parada: gatilhos por TEMPO (ausência de evento), então
# rodam de hora em hora e a trava no event_log (regra:negócio:âncora) segura a
# repetição enquanto a âncora não mudar. Minuto 37, e não o 23 da data do funil:
# as duas varrem crm_leads e não devem disputar a mesma batida num self-host pequeno.
37 * * * *|60|api/v1/cron/lead-time-triggers
# A COBRANCA DOS SEUS CLIENTES. De hora em hora: a reativacao chega pelo aviso
# do provedor, em segundos, e a hora so pesa na regua, que conta em dias. Minuto
# 43, longe das outras varreduras horarias. Chave desligada: sai na hora.
43 * * * *|120|api/v1/cron/cobranca
# O canal mudo (doc 11, decisão B): varredura de banco, sem rede, com régua em
# DIAS. Diária e de madrugada porque o estado que ela lê muda em dias — de 5 em
# 5 minutos seriam 288 varreduras para nada, e o aviso chegaria na mesma hora.
50 5 * * *|60|api/v1/cron/canal-mudo-watcher
# O TOKEN DO INSTAGRAM (0984): o token longo vale 60 dias e só se renova com
# 24h de idade; a rodada pega quem vence em menos de 20 dias. Diária basta, e
# rodada vazia não chama a Meta nem audita.
35 6 * * *|120|api/v1/cron/meta-social-tokens
# A FILA DE RESPOSTAS A COMENTÁRIOS DO INSTAGRAM (0991). De minuto em minuto:
# a resposta privada é a DM que a pessoa espera logo depois de comentar. O teto
# de 600 por hora por conta fica dentro da rodada; fila vazia é uma consulta e
# não audita.
* * * * *|60|api/v1/cron/meta-social-fila
0 12 * * *|60|api/v1/cron/lgpd-sla-watcher
30 3 * * *|120|api/v1/cron/kb-conversations-batch
15 4 * * *|60|api/v1/cron/sync-model-catalog
# A CONCILIAÇÃO DIÁRIA DO ASAAS (F5, Tarefa 16, decisão 21). 04:30 UTC, ANTES
# do conferidor de vencimento (05:40): ela é a rede de segurança para o que o
# webhook (Tarefa 12) e o processador por minuto (Tarefa 13) não pegaram
# sozinhos - pedido preso sem evento aplicado, assinatura removida no Asaas
# sem o webhook ter chegado, cobrança vencida cuja remoção falhou antes.
# Teto de 200 GET ao Asaas por rodada (lib/billing/asaas/conciliar.ts):
# timeout de 120s cobre folga de sobra para essa varredura diária, sem
# disputar a mesma janela de I/O das rodadas de billing que vêm depois (04:55,
# 05:25, 05:40). Sem ASAAS_ENABLED a rodada não toca banco nem rede.
30 4 * * *|120|api/v1/cron/conciliar-asaas
40 4 * * *|120|api/v1/cron/data-retention
0 8 * * *|60|api/v1/cron/proposal-expiry
30 8 * * *|60|api/v1/cron/proposal-promised-not-created
0 6 * * 0|60|api/v1/cron/proposal-acceptance-rate
55 4 * * *|60|api/v1/cron/conferir-contadores-de-plano
# A CARTEIRA DE TOKENS (F2-B, Tarefa 8). 05:25 UTC (este container roda com
# TZ: UTC, docker-compose.prod.yml), que são 02:25 em América/São_Paulo:
# ainda dentro do MESMO dia civil paulista, só com 2h25 dele decorridas. Por
# isso o teto da instalação (decisão 15) confere o DIA ANTERIOR completo
# nesse fuso, nunca "hoje" (item 12 da revisão, 23/09/2026; ver
# lib/billing/tokens/conferir-carteira.ts). Meia hora depois do conferidor
# de contadores acima, para as duas rodadas diárias de billing não disputarem
# a mesma janela de I/O no banco. Teto de 90s (maior que o irmão, 60s): além
# de conferir o saldo materializado de cada organização (mesma forma do
# irmão), esta rodada também recupera débito pendente em VOLTAS por
# organização (até 20 × 500 chamadas, ver lib/billing/tokens/conferir-
# carteira.ts) antes de conferir a carteira dela, uma rodada normal fica bem
# abaixo disso (o gatilho já debita quase tudo em tempo real), mas o teto
# folgado evita o curl -m cortar uma rodada que, por algum motivo raro,
# tenha muito para recuperar.
25 5 * * *|90|api/v1/cron/conferir-carteira-de-tokens
# O VENCIMENTO DA ASSINATURA (F4, Tarefa 5). 05:40 UTC (este container roda
# com TZ: UTC, docker-compose.prod.yml), que são 02:40 em América/São_Paulo:
# ainda dentro do MESMO dia civil paulista, mesmo fuso fixo (Brasil não tem
# mais horário de verão) dos dois conferidores de billing acima. 15 minutos
# depois de conferir-carteira-de-tokens (05:25, até 90s de execução): folga
# de sobra para as três rodadas diárias de billing não disputarem a mesma
# janela de I/O no banco. Só uma RPC por organização (fn_billing_conferir_
# vencimento, ver lib/billing/assinatura/conferir-vencimentos.ts), sem passo
# extra tipo o débito pendente da carteira: teto de 60s, igual ao irmão mais
# simples (conferir-contadores-de-plano).
40 5 * * *|60|api/v1/cron/conferir-vencimentos
# A RÉGUA DE AVISO DE RENOVAÇÃO (D-177, parte 2). Uma vez ao dia, 11:00 UTC (este container roda com TZ:
# UTC), que são 08:00 em América/São_Paulo: o aviso chega no começo do expediente do cliente, e os marcos
# (30, 15, 7 e 1 dia antes do último dia de acesso e o próprio dia) são contados em datas de São Paulo,
# então a hora do dia não muda o marco. Avisa quem tem plano que NÃO renova sozinho (parcelado ou Pix);
# varredura de banco mais um e-mail por administrador, sem chamada ao Asaas. Teto de 180s: a rodada para
# sozinha aos 150s e deixa o resto para o dia seguinte. Depois do conferir-vencimentos (05:40), para o
# aviso olhar o contrato já conferido.
0 11 * * *|180|api/v1/cron/avisar-renovacao
# O AVISO DE RENOVAÇÃO NO CARTÃO (COB-04, e-mail). Uma vez ao dia, 11:05 UTC (08:05 em América/São_Paulo), logo
# depois da régua acima: ela avisa quem NÃO renova sozinho, esta avisa quem tem assinatura viva no cartão, de 1 a
# 3 dias antes da cobrança. Varredura de banco que só ENFILEIRA o aviso (o envio é do cron enviar-emails-de-conta,
# abaixo), sem chamada ao Asaas; orçamento interno de 45s dentro do teto de 60s.
5 11 * * *|60|api/v1/cron/avisar-renovacao-no-cartao
# A RÉGUA DE COBRANÇA DO PEDIDO NÃO PAGO (COB-05 com o link da fatura, migration 1026). Uma vez ao dia, 11:10 UTC
# (08:10 em América/São_Paulo), logo depois do aviso acima. Pedido de assinatura que ainda não foi pago: avisa 2 dias
# antes do vencimento, no dia, 2 dias depois e 1 dia antes da suspensão (ou do último dia da fatura no Asaas), só o
# marco mais recente. Um GET no Asaas por pedido com marco a enfileirar (paga ou removida não recebe aviso); só
# ENFILEIRA (o envio é do cron enviar-emails-de-conta). Orçamento interno de 90s dentro do teto de 120s.
10 11 * * *|120|api/v1/cron/avisar-fatura-em-aberto
# O AVISO DE TOKENS DE IA ACABANDO (IA-02, e-mail). A cada 15 minutos: o 100% é urgente e a rodada vazia é uma
# consulta curta. Quem detecta o cruzamento de 80% e 100% é o banco, no débito de cada chamada
# (fn_billing_avisar_carteira); este cron só lê as linhas das últimas 48h e ENFILEIRA o aviso, uma vez por nível por
# ciclo (o envio é do cron enviar-emails-de-conta, abaixo). Nada é comparado no caminho quente das mensagens.
*/15 * * * *|60|api/v1/cron/avisar-tokens-acabando
# O ENVIO DOS E-MAILS DE CONTA E DE COBRANÇA (fila billing_emails_enviados, migration 0952). Minuto a minuto: quem
# paga, cancela ou é suspenso espera o e-mail em segundos, e o aviso que falhou volta a tentar com espera crescente
# (1, 5, 15, 60 e 240 min, 6 tentativas). Lote de 20 por rodada e orçamento interno de 40s (lib/email/conta-e-
# cobranca/enviar.ts) dentro do teto de 55s do curl: a rodada para sozinha antes de o curl cortar, e o que não
# começou volta à fila sem gastar tentativa. Rodada vazia é uma chamada de RPC. Sem SMTP nem Resend configurados não
# reserva nada. Os gatilhos (processador do Asaas, conferidor de vencimentos, cadastro, os dois avisos acima) só
# enfileiram; nenhum deles espera servidor de e-mail.
* * * * *|55|api/v1/cron/enviar-emails-de-conta
# A RETENÇÃO DE MÍDIA (upstream). 05:20 UTC, janela própria, antes das rodadas
# diárias de billing acima (05:25 e 05:40), para não disputar I/O com elas.
20 5 * * *|120|api/v1/cron/media-retention
# AS RECORRÊNCIAS. Uma vez ao dia é o bastante: o que ela gera é uma conta a
# pagar, e a diferença entre nascer às 5h ou às 17h não muda nada para quem paga.
# Barato: uma consulta por instalação, e quem não tem molde nenhum sai na hora.
50 5 * * *|60|api/v1/cron/recurring-entries
# O RECIFRADOR DAS CREDENCIAIS DE IA (D-168, parte 2). Uma vez ao dia, 06:30 UTC, em lote pequeno: leva a
# chave de provedor gravada no formato antigo para o formato preso à organização e à linha. Idempotente:
# sem nada no formato antigo vira uma varredura curta. Só depois de a resposta dizer restantes 0 e falhas 0
# é que se liga AI_CRED_RECUSAR_LEGADO (ver o cabeçalho da rota).
30 6 * * *|120|api/v1/cron/recifrar-credenciais-de-ia
# A EXCLUSÃO DOS DADOS DEPOIS DO CANCELAMENTO (D-209, migration 0959). Uma vez ao dia, 06:00 UTC (03:00 em
# América/São_Paulo), depois do conferir-vencimentos (05:40), que é quem move o contrato para cancelada/suspensa.
# Programa quem acabou de perder a assinatura, enfileira os avisos de 30 e 7 dias (o envio é do cron
# enviar-emails-de-conta) e exclui as organizações cujos 90 dias passaram: arquivos do Storage, conexões no
# provedor e o banco. Orçamento interno de 120s dentro do teto de 170s do curl; o que não couber fica para amanhã.
# Rodada vazia é uma sincronização e duas consultas curtas, e não audita.
0 6 * * *|170|api/v1/cron/exclusao-de-dados
"

# CRONTAB_PATH é ponto de injeção do teste (tests/shell/scheduler-entrypoint.test.sh).
# Sem ele este script só seria exercitável dentro de um contêiner — e o único
# artefato executável novo desta entrega ficaria sem gate nenhum, que foi
# exatamente o achado da revisão adversarial.
DESTINO="${CRONTAB_PATH:-/etc/crontabs/root}"

umask 077
: > "$DESTINO"
echo "$CRONS" | while IFS='|' read -r quando timeout rota; do
  [ -n "$rota" ] || continue
  # O resultado de cada batida (código HTTP) é gravado e as falhas vão para o log
  # do contêiner: antes a saída ia para /dev/null e um segredo divergente dava 401
  # em todos os crons sem nenhum sintoma. Ver docker/scheduler/bate-cron.sh e o
  # healthcheck.
  printf '%s %s %s "%s/%s"\n' \
    "$quando" "$BATE" "$timeout" "$APP_ORIGIN" "$rota" >> "$DESTINO"
done

exec crond -f -l 2
