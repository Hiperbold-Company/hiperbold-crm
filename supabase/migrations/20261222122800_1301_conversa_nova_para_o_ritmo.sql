-- manifest: aviso de muitas conversas novas no número (oficial #6106): `messages.abre_conversa` marca a primeira mensagem de uma conversa sem mensagem anterior, e um índice parcial serve a contagem por conexão. Só avisa, nada bloqueia envio.
--
-- 1301: A marca é gravada pelo envio (`sendMessageHandler`), que é por onde passam tela, token, MCP, IA e campanha.
-- Uma coluna com default constante (não reescreve a tabela) e um índice parcial; nenhuma função, nenhum grant.
--
-- Sem preencher o passado: a janela do aviso é móvel, de 1 e 24 horas, e se enche sozinha em um dia.
--
-- Diferença do oficial: sem as colunas de limite por conexão em `channel_knobs`, que nenhuma tela grava.
-- O app anterior ignora a coluna. Desfazer: drop index + drop column.
-- Prova: tests/invariants/conversa-nova-para-o-ritmo.test.ts.

alter table public.messages
  add column if not exists abre_conversa boolean not null default false;

comment on column public.messages.abre_conversa is
  'true = primeira mensagem de uma conversa sem mensagem anterior, enviada por nós. É a régua do aviso de ritmo por conexão; não bloqueia envio.';

create index if not exists messages_conversa_nova_por_conexao_idx
  on public.messages (organization_id, channel_session_id, sent_at)
  where abre_conversa;
