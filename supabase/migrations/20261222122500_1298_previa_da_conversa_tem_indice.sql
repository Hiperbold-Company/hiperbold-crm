-- 1298 — a busca pela prévia da conversa lia a tabela inteira
-- manifest: **A prévia da conversa ganha índice de trigrama.** A busca da caixa de entrada por token ou agente (sem RLS) casa `last_message_preview` com `ilike '%termo%'`, o único ramo do `or` sem índice: a consulta lia todas as conversas. Só índice, nenhum resultado muda. Na tela (com RLS) o plano não muda. Idempotente.
-- A criação bloqueia a ESCRITA em `conversations` enquanto dura (a leitura segue). Em base
-- grande, criar antes, fora de transação, em horário calmo:
--   create index concurrently if not exists idx_conversations_preview_trgm ...

create index if not exists idx_conversations_preview_trgm
  on public.conversations using gin (last_message_preview public.gin_trgm_ops);
