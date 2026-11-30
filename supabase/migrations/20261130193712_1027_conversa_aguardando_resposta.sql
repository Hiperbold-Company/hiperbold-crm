-- manifest: **Filtro "Aguardando resposta" do Chat (fork Hiperbold, 30/11/2026).** `conversations.awaiting_reply`, coluna gerada (stored) verdadeira quando a última mensagem é do cliente (`last_inbound_at` posterior a `last_outbound_at`, ou sem nenhuma nossa), e o índice parcial `idx_conversations_awaiting_reply` na ordem da lista. Espelho no apêndice do `supabase/baseline.sql`.
--
-- Por que coluna gerada: o PostgREST não compara duas colunas num filtro, e filtrar em memória depois de
-- paginar devolveria páginas curtas (o defeito que o "Não lidos" já pagou). A régua é a mesma dos cartões
-- "Aguardando resposta" de Início e Métricas (`cliente_esperando`): `last_inbound_at > last_outbound_at`,
-- estrito — empate não conta como espera. Qualquer mensagem nossa (pessoa, IA ou o próprio celular) move
-- `last_outbound_at` e tira a conversa do filtro; quem mantém os dois carimbos é
-- `fn_mark_conversation_message` e o envio pelo CRM (`app/api/v1/messages/_handler.ts`).
--
-- Grupos ficam de fora pelo filtro da API (`is_group = false`), não pela coluna: a coluna diz o fato.
--
-- ⚠️ `add column ... generated ... stored` reescreve a tabela sob lock exclusivo. Idempotente:
-- `add column if not exists` e `create index if not exists`. Sem dado a corrigir: a coluna se calcula sozinha.

-- lock_timeout curto: com o app no ar, o ALTER não pode enfileirar a Inbox
-- atrás de uma transação longa. Se não pegar o lock em 3s, falha e a próxima
-- aplicação tenta de novo (o update.sh reaplica o baseline).
do $d1027$
begin
  perform set_config('lock_timeout', '3s', true);
  alter table public.conversations
    add column if not exists awaiting_reply boolean
    generated always as (
      last_inbound_at is not null
      and (last_outbound_at is null or last_inbound_at > last_outbound_at)
    ) stored;
end
$d1027$;

comment on column public.conversations.awaiting_reply is
  '1027: verdadeiro quando a última mensagem da conversa é do cliente (last_inbound_at posterior a last_outbound_at, ou nenhuma nossa ainda). Gerada a partir dos dois carimbos; é o filtro "Aguardando resposta" do Chat (a API exclui grupos).';

create index if not exists idx_conversations_awaiting_reply
  on public.conversations (organization_id, last_message_at desc nulls last)
  where awaiting_reply;
