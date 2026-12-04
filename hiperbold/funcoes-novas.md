# Funções novas: decisões e plano por fases

Fonte única das decisões do Filipe sobre as funções novas do Hiperbold CRM, em duas origens:
1. **Design v2 (protótipo v49):** Fases 1 a 3 e Levas 1 a 4.
2. **Repositório oficial (DeskcommCRM v1.101 a v1.130):** triagem em `~/temp/2026-12-01/upstream/triagem-1.101-1.130.md`.

## Regras de entrega (valem para todas as fases)
- Uma fase por vez, cada uma em branch própria a partir da `main`.
- Cada fase vai para a prévia do homolog. O Filipe testa e valida, e só então ela vai para a produção.
- Nada de função nova na `main` antes do teste do Filipe.
- Do oficial se traz **adaptando** ao fork, nunca por merge cego (522 arquivos em conflito no ensaio de 30/11).
- Melhorias por área (item 3 da triagem) entram **uma a uma**: compatibilidade, teste e validação antes de publicar.
- Toda mudança de banco: migration versionada, apêndice no `baseline.sql` e aplicação na produção só com o OK do Filipe, antes do deploy.

## Decisões do Filipe (02/12/2026)

### Interesse especial

**(a) Ligação automatizada.**
- Trazer o update do oficial (v1.101 a v1.130) para o módulo de voz que já está no código, escondido em `lib/hiperbold/funcoes-ocultas.ts`. O módulo cobre:
  - WaCalls (voz pelo WhatsApp);
  - SIP com agente de voz;
  - OpenAI Realtime;
  - vozes ElevenLabs;
  - agente de voz que mexe na agenda.
- A evolução própria do módulo vem **depois** de trazer o update.
- **Cold Call interessa**, principalmente se o usuário puder fazer ligações pelo WhatsApp de dentro do CRM.

**(b) E-mail automatizado.**
- Trazer o módulo **inteiro** do oficial:
  - cadências de e-mail (1.105);
  - conta Resend da empresa com DNS verificado (1.105);
  - descadastro em um clique e por hash (1.105);
  - base da campanha por e-mail (1.109);
  - bloco condicional de campo no texto (1.111).
- Depois, em outro momento: decupar em detalhes e evoluir para **Amazon SES**, com autenticação de domínio (SPF, DKIM e afins).

### Item 3: melhorias por área
O Filipe gostou dos itens listados em todas as áreas. Entram **um a um**, na ordem das fases abaixo.

### Item 4: duplicidades
- **Meta de vendas:** trazer a meta **por vendedor**. **Por funil não.** Ela soma à meta mensal da empresa, que o fork já tem desde a Leva 2.
- **Mensagens agendadas:** trazer a **recorrência**. Já feito na fase "Agenda e tarefas".
- **Campos que a IA lê:** trazer a opção de o agente de IA **ler o campo quando marcado**. A regra do fork continua valendo: campo restrito nunca chega à IA.
- Nas outras duplicidades vale a versão do fork, e nada do oficial é trazido:
  - coexistência do WhatsApp;
  - motivos de perda (por empresa, decisão de 24/11);
  - excluir contato com negócio aberto;
  - setores.

### Item 5: o que fica de fora
Fica de fora, como proposto:
- Prospecção;
- conversões;
- Google Ads e Meta Ads;
- pagamentos do cliente final;
- módulos de agência;
- Amigo;
- Ouvidoria;
- Status do WhatsApp;
- cobrança e planos do oficial;
- módulos setoriais;
- Telegram;
- Chat no site;
- TikTok;
- correções só de teste ou renumeração.

Agenda do Outlook também fica de fora (decisão de 01/12).

### Outras decisões
- **Débito prioritário:** migrar o banco de produção do Supabase na nuvem para o Supabase auto-hospedado, logo depois das funções novas (01/12).
- **Campanha automatizada por e-mail e ligação automatizada** foram tratadas como projeto próprio em 01/12. Em 02/12 o Filipe pediu para trazer os dois módulos do oficial agora (fases 9 e 10). A evolução própria de cada um continua depois.

## Plano por fases

Situação em 02/12/2026. Origem: **v2** = design v2; **of.** = repositório oficial.

| # | Fase | Origem | Conteúdo | Situação |
|---|---|---|---|---|
| 0 | Funções do design v2 | v2 | Fase 2 e Levas 1 a 4 (confirmação nas ferramentas da IA, ações, sugestões, etiquetas, plano exigido, marcador de IA) | Completa e na prévia desde 02/12 (envio 72745d5ccf, migrations até 1050), aguardando teste do Filipe. O ajuste de "Atualizar uma oportunidade" desligado (a IA ainda gravava campo personalizado do negócio) já foi feito (7b3baeab86, 2a5b2dd4ba) |
| 1 | Agenda e tarefas | of. 1.114, 1.120, 1.123, 1.126 | Tarefa que se repete; mensagem agendada que se repete | Na prévia desde 02/12 (envio 72745d5ccf, com o visual v2 e os ajustes da reauditoria), aguardando teste do Filipe |
| 2 | Atendimento e IA | of. 1.111, 1.124 a 1.126 | IA não manda depois que uma pessoa assume; devolução automática não toma conversa assumida; mensagens seguidas viram uma resposta; anotações na lateral; anexo com nome original | Na prévia desde 02/12 (envio bd15f891b1, migration 1051), auditada e corrigida, com o visual v2; suíte inteira verde; aguardando teste do Filipe |
| 3 | Funil | of. 1.118 a 1.125 | Cor da etapa na tela; critério da etapa para o assistente; reordenar etapas arrastando; levar vários negócios para outro funil | Na prévia desde 02/12 (envio f0e5ce975f, sem migration), auditada duas vezes, com o visual v2; suíte inteira verde; aguardando teste do Filipe |
| 4 | Meta de vendas por vendedor | of. 1.119, 1.128 | Meta por vendedor, somada à meta mensal da empresa; sem meta por funil | Na prévia desde 02/12 (envio 459a0f7664, migration 1052), auditada e corrigida, com o visual v2; aguardando teste do Filipe |
| 5 | Campos que a IA lê | of. | Marcar por campo o que o agente lê; campo restrito continua bloqueado; campos existentes nascem marcados | Na prévia desde 02/12 (envio fa0c9b75cf, migration 1053), auditada duas vezes e corrigida, com o visual v2; aguardando teste do Filipe. Três acertos menores da reauditoria já na integração, sobem na próxima prévia |
| 6 | Contatos e LGPD | of. 1.104, 1.117 | CPF na ficha; contato apagado não volta pela agenda do WhatsApp; API diz só se há CPF (quebra compatibilidade, avaliar) | Na prévia desde 02/12 (envio fa0c9b75cf, migration 1054), auditada duas vezes e corrigida, com o visual v2; aguardando teste do Filipe |
| 7 | Relatórios | of. 1.124, 1.126 | Filtro por tag do negócio e período num campo só no Desempenho que o fork já tem (opção C do levantamento) | Na prévia desde 02/12 (envio 6b4cace200, migration 1057), auditada e corrigida, com o visual v2; aguardando teste do Filipe. Painel "Vendas" separado e "registrar venda em qualquer negócio" ficam para decisão do Filipe (ver Decisões em aberto) |
| 8 | Follow-up e automação | of. 1.130 e outros | Follow-up por motivo da perda; gatilhos novos (cuidado com as automações visuais do fork) | Na prévia desde 02/12 (envio 6991332de7, migrations 1058 a 1060), auditada em três rodadas e corrigida, com o visual v2; aguardando teste do Filipe. ATENÇÃO: regras já cadastradas com gatilho ganho/perdido/parado passam a enviar |
| 9 | E-mail automatizado | of. 1.105, 1.109, 1.111 | Módulo inteiro (ver item b) | Na prévia desde 02/12 (envio a6a2bbbba3, migrations 1063 e 1064): transporte, motor das cadências, telas, conta Resend da empresa e bloco condicional no texto, auditados e corrigidos, com o visual v2; aguardando teste do Filipe. Instalar o módulo Cadências pela tela não dá mais tempo esgotado (varredura global saiu da provisionadora, commit 0a757e0c02). ADIADA: a base da campanha por e-mail (sem efeito visível no oficial; vai junto do envio por SES; material em `~/temp/2026-12-02/email/e6/`). SES, SPF e DKIM depois |
| 10 | Voz e ligações | of. 1.101 a 1.123 | Update do módulo oculto (ver item a); Cold Call; ligar pelo WhatsApp de dentro do CRM | Juntada na integração em 02/12 (migration 1066), auditada em seis rodadas e corrigida; envio 32b5f98e7d à prévia. Inclui pareamento do WhatsApp, agente de voz pela aba Telefone, bloqueio de chamadas recebidas, conversas e ligações dos números na ficha, gatilho de ligação perdida e agenda na ligação (só contato que já existia, 2 por ligação, confirmação falada). Continua oculta (acesso antecipado por empresa, lista vazia). Falta: ajustes visuais do design (branch `design/voz-ajustes-visuais`), teste em ligação real (tronco SIP, OpenAI Realtime, imagem do WaCalls) e as decisões do dono |
| 11 | IA, MCP e tokens | of. 1.117, 1.126, 1.130 | Ferramentas MCP novas; ChatGPT por OAuth; rotas abertas a token de integração (com plano de permissões) | Juntada na integração em 02/12, auditada em três rodadas; envio 32b5f98e7d à prévia: contagens da IA com teto, estado dos números para a equipe (`crm_get_channel_status`), cinco leituras abertas a chave de integração (setores, equipe atribuível, produtos, etiquetas de contato e de conversa) com limite de taxa, custo do produto só para gerente. Parado para decisão do dono: tarefas pela IA/token, pausar/retomar IA, ChatGPT por OAuth, rotas de escrita por token, disponibilidade dos atendentes, ligações, horários do canal e agenda por chave |
| 12 | Canais | of. 1.130 | Modo de teste do número na campanha (TikTok e Chat no site ficam de fora) | Juntada na integração em 02/12, auditada; envio 32b5f98e7d à prévia: aviso do número em modo de teste na campanha (N vão falhar, mais de 1.000, não deu para conferir), com o visual v2 |
| 15 | Oficial 1.131 e 1.132 | of. 1.131, 1.132 | Levantamento de 03/12 (29 itens) abaixo, na seção "Fase 15" | Integrada (topo `7ab1c0b5f8`): correções sem decisão (WAHA 2026.10.1 e versão do WhatsApp Web pelo .env, hono, Editar horário, health com cota, campanha que prende, 1085, IA cala diante de robô), regra em horas, etiqueta de contato novo (1086), modo simples do agente com aba Desempenho, topo do Inbox e follow-up no celular, visual v2 do design. Conferência completa verde (typecheck, unit, banco); falta a medição do design no celular, na prévia |
| 16 | Oficial depois da 1.132 | of. main (41 commits até 03/12) | (a) condição do follow-up "a tarefa criada por este fluxo foi concluída" (1087 e 1096); (b) desempenho do RLS #5422, leitura sem pagar a regra de escrita: lote 1 (25 tabelas, 1088, 1089, 1092 a 1095), lote 2 (CRM, financeiro, agendamentos, 1097 em diante), lote 3 bloqueado (contact_identities não existe no fork; api_tokens contraria a decisão do fork); (c) piso de segurança de cross-spawn e terser | **Publicada na 2.10.0 em 03/12** (PR #76; migrations 1028–1098 na produção; redesign ligado em CBEXS, Edegar, Hand Roll Sushi e Home Duo) |
| 17 | Oficial depois da fase 16 | of. main (41 commits até 03/12, noite) + feed do catálogo (#3587, #4179, #4871) | Diretos: prévia de link na API oficial, colunas do admin no idioma, reconnect com erro próprio; retomada da IA (#5568); FAB do Inbox no celular (#5583, com o design); estoque preservado na planilha de preço; pagamento manual na cobrança (decisão do Filipe 03/12: trazer); feed do catálogo como módulo opcional (decisão do Filipe 03/12: trazer). Fora por decisão do Filipe (03/12): kwanza e o kit de atualização. Campanhas por e-mail (#5575) dependem de canal de e-mail na campanha, que o fork não tem | Feed do catálogo: juntado na integração (topo ce69aa82bc, migrations 1140 e 1141) em 04/12, com visual v2, auditado (sem alto/médio; 4 baixos corrigidos), test:db do feed verde e suíte unitária da integração verde (47.604). Falta prévia e teste do Filipe. Diretos, retomada e pagamento manual: ver lote da leva 3 |
| 18 | Enriquecimento de leads | plano próprio (hiperbold/planos/2026-12-04-enriquecimento-de-leads.md) | Botão "Buscar dados da empresa" na lateral do Chat e na ficha | Pronta e auditada (achados corrigidos; limite por pessoa 30/h e por empresa 120/h; campos restritos nunca vão à busca; só o país da empresa vai ao provedor; export LGPD inclui). Juntada na integracao/leva3 (9733b247cf) e na prévia de 04/12 (previa/2026-12-04b, ac570a189c). Falta medição do design na prévia e teste do Filipe |
| 19 | Oficial depois de 03/12, 18h | of. main (47 merges; levantamento em ~/temp/2026-12-04/oficial-novo/) | 25 diretos em 5 lotes, 4 com tela (v2), 10 dependências, 6 fora (TikTok, kit, releases) | Fase 17 fechando: FAB do Inbox #5583 (feat/oficial-f17-retomada-fab, auditado), retomada #5568 parcial (token/MCP dependem de arquivos que o fork não tem), feed #5604/5605 (fix/oficial-feed-fotos-estoque, auditado e corrigido), pagamento manual #5482/#5613 (feat/oficial-f17-pagamento-manual, migration 1170, em auditoria; card com o design). Lote 1 (mídia/inbox: #5502, #5611, #5585, #5588, #5584) em execução |
| 13 | Infra | of. 1.125 | Backup e disco no update; update.sh sem rodar em paralelo | ADIADA (prioridade baixa): as melhorias são do kit self-host, que a produção do fork não usa. A lacuna real (guarda de disco no backup de produção) entra na Fase 14 |
| 14 | Migração do Supabase | — | Supabase na nuvem para auto-hospedado | Débito prioritário, logo depois das fases |

As fases 1 a 3 já estavam em andamento em branches separadas quando o plano foi escrito. Cada uma vai para a prévia e para o teste do Filipe **separadamente**. Da fase 4 em diante, uma por vez.

## Decisões em aberto (para o Filipe)

- **Registrar venda em qualquer negócio (oficial 1.124):** venda como registro próprio, com recompra no mesmo negócio, e o Valor passando a ser a soma das vendas. No fork conflita com os produtos do negócio (migration 0972, Valor = soma dos itens), com a carteira fechada e com a meta de receita, que só enxergam o negócio ganho. Trazer ou não? Se sim: quem manda no Valor, e venda fora do ganho conta na meta?
- **Projeção da meta no começo do mês:** dividir pelos dias corridos exagera nos primeiros dias. Pôr um piso de dias antes de mostrar a projeção?
- **Quem troca o documento do contato:** hoje atendente troca sem ver, e o valor anterior se perde. Limitar a gerente para cima?
- **Contato excluído pela equipe (sem pedido LGPD) volta pela agenda do celular:** impedir exige guardar uma marca de exclusão.
- **IA calada quando o responsável responde pela tela:** veio do oficial como "até devolver ao automático" (antes voltava em 5 minutos). Manter?
- **Chave Ligar/Desligar das ações da IA:** vale para as ações que mudam dados. Estender às de leitura e de agenda?
- **Rastreio de abertura das cadências de e-mail:** o consentimento é declarado pelo vendedor ao inscrever (como no oficial; desligado por padrão). Aceitar ou exigir prova do próprio contato?
- **Descadastro das cadências:** vale só para as sequências de e-mail; não marca recusa de marketing nos outros canais. Marcar?
- **Cold call pelo WhatsApp:** usa cliente não oficial (WaCalls); volume pode bloquear o número. Usar número dedicado? Quem vê voz durante o teste (só a empresa em acesso antecipado)?
- **Plano mínimo do módulo de cadências** e nome/descrição na vitrine de módulos.
- **Período personalizado no Início do novo visual** (hoje só Hoje/7/30 dias lá).
- **Base da campanha por e-mail (etapa 6 do e-mail):** adiada para o projeto do SES, porque no oficial não envia nem pode ser ligada. Trazer agora mesmo assim?
- **Fase 11, itens parados:** tarefas pela IA e por chave de integração; IA pausando/retomando o atendimento, fechando conversa e editando a ficha; ChatGPT por OAuth (o CRM como conector, com teto de papel e MFA); rotas de escrita por chave de integração.
- **Procedência da imagem do WaCalls:** vem do repositório do projeto oficial, com digest fixado; conferir a atestação antes de ligar a voz em produção.

- **Agenda pela voz, identidade de quem liga (02/12):** na ligação a pessoa é identificada só pelo número, que pode ser forjado. Já ficou decidido tecnicamente: a IA de voz não fala o título do compromisso nem os passados, só atende contato que já existia e tem teto de marcações por ligação. Falta o dono decidir: para REMARCAR por voz, exigir um código enviado ao WhatsApp do contato, ou só avisar o contato pelo WhatsApp a cada remarcação, ou deixar como está.

- **Voz, gatilho "ligação não atendida" (02/12):** hoje ele existe nas Regras (com o campo de horas para não repetir) e aparece na lista das Automações novas sem o campo de horas. Decidir: o gatilho entra completo nas Automações novas (com horas), ou fica só nas Regras por enquanto.
- **Voz, prévia da voz no agente (02/12):** a prévia de voz só existe na tela de provedores; decidir se a aba Voz do agente também deve ter o botão de ouvir a voz escolhida, e se os nomes de modelo/voz devem aparecer com rótulo amigável em vez do código (ex.: "marin").


- **Agenda por chave de API, cancelar (02/12):** o Filipe pediu abrir marcar e remarcar, mas a rota já aceitava chave antes, inclusive CANCELAR. Passam chaves de operador de IA, gerente e admin (chave de atendente não), e também o token do próprio agente de IA; essas chaves mexem em compromisso de qualquer colega. Decidir: manter o cancelar por chave, ou fechar o cancelar.
- **Etiqueta de conversa por chave de atendente (02/12):** no modo padrão de visibilidade ("meus e sem dono"), uma chave de atendente etiqueta conversa de colega que o dono da chave não veria na tela; só o modo "só os meus" restringe. Decidir se a chave deve seguir a mesma visão da tela.

## Decisões do Filipe em 02/12 (tarde)

- **Limite nas leituras por chave que já existiam:** juntar com limite MAIOR para leitura (não os 60 por minuto do MCP), para proteger o servidor sem travar integração de cliente.
- **Remarcar por voz:** a remarcação acontece na ligação e o contato recebe um aviso no WhatsApp a cada remarcação feita por voz (sem código).
- **Gatilho "ligação recebida não atendida":** entra completo nas Automações novas (editor visual), com o campo de horas, igual às Regras.
- **Aba Voz do agente:** botão de ouvir a voz escolhida na própria aba e nomes amigáveis no lugar dos códigos do provedor.

## Decisões do Filipe em 02/12 (noite)

- **Acelerar:** mais sub-agentes em paralelo, cada um na própria branch, com junção pelo chat principal; o chat de design também implementa.
- **Tarefas pela IA:** o agente cria, lista e conclui tarefas do contato que está atendendo; não exclui. Chave de API continua sem acesso a tarefas.
- **IA na conversa:** o agente fecha a conversa resolvida e edita a ficha do contato (campos liberados). Pausar/retomar a IA e reabrir conversa continuam só com pessoas.
- **ChatGPT por login (OAuth):** fica para depois.
- **Escrita por chave de API:** liberar etiquetas de contato e de conversa, produtos (criar e alterar, chave de gerente) e agenda (marcar e remarcar).

## Estado em 03/12, madrugada

- **Prévia:** envio `7ab1c0b5f8` com a Fase 15 inteira (1085 e 1086) e o visual dela. Antes, `a8fc0728d2` (conferência completa verde), com os débitos de segurança do WAHA, das conexões e do arquivo de webhook (1080 a 1084). Antes dele, `e1d76cf481` levou as migrations até a 1079 e tudo o que estava na integração: visual v2 de 02/12, IA (tarefas, fechar conversa, editar ficha), escrita por chave de API, eventos e passagem, módulos sem colisão de nome, "devolver ao automático" em empresa "só os meus".
- **Todas as fases das funções novas (0 a 12) estão na prévia aguardando o teste do Filipe.** O que sobra são as decisões em aberto abaixo.

## Estado em 02/12, fim do dia

- **Prévia no ar:** envio `b3bf16b85a` (conferido com typecheck, suíte de unidade inteira e suíte de banco inteira). Leva as migrations até a 1072.
- **Na integração, aguardando a conferência completa do topo `33afb4499a` para o próximo envio:** visual v2 das funções de 02/12 (chat de design), séries de tarefa na LGPD (1074), IA › Ações com conversa por execução (1073), sobras de segurança (1075), evento de conversa exige visibilidade (1076), escrita por chave de API (etiquetas, produtos), tarefas pela IA (o agente lista e conclui só as que ele criou; 3 por cliente a cada 24 h, 60 por empresa por hora).
- **Em correção, fora da integração:** IA fecha conversa e edita ficha (branch `feat/ia-fecha-e-edita`; troca de e-mail existente vira proposta para a equipe).
- **Regra de conferência antes de cada envio à prévia:** typecheck nas duas metades, `pnpm test:unit` inteiro e `pnpm test:db` inteiro (rodar só os invariantes da mudança deixou passar duas falhas em 02/12).
- **Migrations da integração, em ordem:** 1049 a 1060, 1063, 1064, 1066 a 1076 (1061, 1062 e 1065 não existem).

## Atenção na publicação
- **1090 (D-172, coexistência e histórico):** aplicar no banco ANTES do deploy (o código grava `channel_sessions.meta_coexistencia` e lê `meta_historico_lotes`); o cron `meta-history-import` (1 min) já vem na imagem do scheduler (`docker/scheduler/entrypoint.sh`); na publicação, conferir com a vps-hiperbold se a produção roda esse scheduler; se os crons forem disparados por outro caminho, acrescentar `POST /api/v1/cron/meta-history-import` a cada minuto.
- **1091 (campanha com imagem):** aplicar ANTES do deploy, depois da 1090 (redefine `fn_messages_media_path_da_conversa`; sem ela todo envio com imagem por QR falha).
- **1087 e 1096 (tarefa do fluxo):** aplicar ANTES do deploy: `criar-tarefa.ts` passa a nomear as colunas novas em todo insert de tarefa; sem elas, nenhuma tarefa é criada.

- **Migration 1083 (arquivo de webhook sem segredo):** o código novo da captação filtra por `webhook_source_id`; sem a 1083 aplicada as telas de histórico da captação dão 500. Aplicar antes do deploy e reaplicar os UPDATEs dela depois (idempotentes) para limpar o que o código antigo gravar na janela.
- **Migration 1081 (chaves de roteamento):** aplicada antes do deploy, o pareamento de voz do código antigo (que gravava pela sessão) falha até o deploy terminar. Voz é função oculta; se houver empresa usando voz na produção, publicar o código antes da 1081.
- **Migration 1080 (webhook WAHA):** a limpeza do arquivo de webhook roda na migration, mas as entregas que o código antigo gravar entre aplicar a 1080 e o deploy ficam com assinatura e token em claro. Depois do deploy, reaplicar só o bloco de UPDATE de `webhook_events_log` da 1080 (é idempotente).
- **Migration 1068 (custo do produto só para gerente): ordem invertida.** Publicar o código primeiro, conferir o deploy, e só então aplicar a 1068 no banco de produção. As demais migrations seguem a regra de sempre (banco antes do deploy).
- **Migration 1072 (configurações da empresa em lote):** antes de aplicar na produção, conferir o dono das funções (`select proname, proowner::regrole from pg_proc where proname in ('fn_atualizar_setting_da_organizacao','fn_settings_da_organizacao_aplicar','fn_settings_da_organizacao_exigir_permissao')`): os três têm de ter o mesmo dono, senão cerca de 20 telas de configuração passam a falhar ao salvar.

## Ajustes pedidos durante os testes do Filipe

- **Cor personalizada na etapa do funil (02/12):** 7ª opção no seletor de cor das etapas (Configurações › Funis › etapas), abrindo o seletor de cor livre e salvando. Motivo do Filipe: há funis com mais de 10 etapas e 6 cores não bastam. Mapa: banco, rota e MCP já aceitam qualquer `#RRGGBB`; só a tela (`app/app/settings/tenant/pipelines/_stages.tsx`) limita à paleta. Status: pronta na integração (e73ee1c03a), sobe no próximo envio da prévia.

## Fase 15: oficial 1.131 e 1.132 (levantamento de 03/12)

- **Trazer sem decisão (correção ou segurança):** 25 e 29 (WAHA: versão do WhatsApp Web pelo `.env` e imagem 2026.10.1; o fork está pinado em 2026.7.2, que o WhatsApp recusa desde 30/11), 22 (piso do hono), 14 (botão "Editar horário" da Equipe transborda), 16 (health mostra 402 do Supabase como cota do plano), 27 (campanha diz qual campanha prende o contato), 21 (apagar no financeiro exige o mesmo papel; o fork não tem policy de DELETE em `financial_accounts`), 12 (IA reconhece atendimento automático do outro lado, comparar com a guarda atual), e conferir 13, 18 e 23 (correções de tela pequenas).
- **Já existe no fork ou não se aplica:** 8 e 9 (leitura de contatos e financeiro já separada da regra de edição), 19 (depende da campanha por e-mail, adiada), 20 e 28 (instalador do kit, que a produção não usa).
- **Avaliar desempenho:** 6, 7 e 26 (leitura de campanhas, agenda e configurações de IA ainda passa pela regra de edição no fork).
- **Decisão do Filipe (função ou aparência):** 1 (regra "sem mensagem" em horas), 2 (etiqueta automática para contato novo), 3 e 11 (editor de agente em modo simples; execuções, histórico e propostas numa aba), 4 (até 3 atalhos externos no menu, por instalação), 5 e 24 (follow-up por nota de chance de compra; espera até a data de um campo relida no vencimento), 10 (topo do Inbox no celular), 17 (canvas do follow-up no celular), 15 (pedido da Nuvemshop pela API da loja).

### Decisões do Filipe na Fase 15 (03/12)

- **Trazer:** editor de agente em modo simples e Execuções, Histórico e Propostas numa aba só; regra "sem mensagem" em horas (12 a 72, quando quem está calado é o cliente); etiqueta automática para contato novo (Configurações › Tags, desligada por padrão); topo do Inbox no celular; follow-up no celular (primeiro bloco fora do zoom).
- **Não trazer agora:** follow-up pela nota de chance de compra; espera que relê a data do campo; atalhos externos no menu; pedido da Nuvemshop pela API da loja.
- Visual v2 das telas novas pedido ao chat de design em 03/12.
