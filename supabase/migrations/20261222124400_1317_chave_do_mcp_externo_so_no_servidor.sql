-- manifest: **A chave cifrada do servidor MCP externo fica no servidor.** `organizations.mcp_externo_chave_encrypted`, `_iv` e `_tag` deixam de ser legíveis pela sessão do navegador: qualquer pessoa da empresa as lia direto no banco. O final da chave (`_last4`) continua legível.
--
-- Complemento da 1313/1314 (migration 9794 do oficial). PODE SER APLICADA COM O CÓDIGO ANTERIOR (2.35.5) NO AR: ele
-- lê essas colunas só com o servidor e não faz `select *` de `organizations` com a sessão.
-- Coluna nova em `organizations` passa a precisar de `grant select (<coluna>)` na migration dela.
-- `anon` recebe as mesmas colunas que tinha: a RLS já não lhe devolve linha nenhuma, e a resposta continua vazia.

do $hb_1317_grants$
declare
  v_colunas text;
begin
  perform set_config('lock_timeout', '3s', true);
  select string_agg(format('%I', a.attname), ', ' order by a.attnum)
    into v_colunas
    from pg_attribute a
   where a.attrelid = 'public.organizations'::regclass
     and a.attnum > 0
     and not a.attisdropped
     and a.attname !~ '^mcp_externo_chave_(encrypted|iv|tag)$';
  revoke select on public.organizations from authenticated, anon;
  execute format('grant select (%s) on public.organizations to authenticated, anon', v_colunas);
end
$hb_1317_grants$;

notify pgrst, 'reload schema';
