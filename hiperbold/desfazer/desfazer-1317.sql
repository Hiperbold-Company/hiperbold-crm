\set ON_ERROR_STOP on
-- Desfaz a 1317: volta a leitura da tabela inteira (inclusive a chave cifrada).
grant select on public.organizations to authenticated, anon;
notify pgrst, 'reload schema';
