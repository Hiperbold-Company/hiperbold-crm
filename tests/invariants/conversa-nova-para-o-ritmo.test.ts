import { describe, expect, it } from "vitest";

import { lastLine, sql } from "./gov-helpers";

/**
 * MIGRATION 1301: a marca de conversa nova existe, nasce desligada, e o índice serve
 * a contagem do aviso de ritmo (`lib/messaging/ritmo-de-conversas-novas.ts`).
 */
describe("migration 1301: conversa nova para o aviso de ritmo", () => {
  it("messages.abre_conversa é boolean, obrigatória e falsa por padrão", () => {
    expect(
      lastLine(
        sql(`select data_type || '|' || is_nullable || '|' || column_default
               from information_schema.columns
              where table_schema = 'public' and table_name = 'messages' and column_name = 'abre_conversa';`),
      ),
    ).toBe("boolean|NO|false");
  });

  it("a contagem por conexão usa o índice parcial", () => {
    const plano = sql(`begin;
set local enable_seqscan = off;
-- Tabela vazia: o planejador empata com o índice genérico. Sem ele, só o parcial atende.
drop index if exists public.idx_messages_channel_session_id;
explain (costs off) select count(*) from public.messages
 where organization_id = '00000000-0000-4000-8000-000000000001'
   and channel_session_id = '00000000-0000-4000-8000-000000000002'
   and abre_conversa = true
   and sent_at >= now() - interval '1 hour';
rollback;`);
    expect(plano).toContain("messages_conversa_nova_por_conexao_idx");
  });
});
