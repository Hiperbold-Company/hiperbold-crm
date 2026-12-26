\set ON_ERROR_STOP on
-- SÓ LEITURA. Empresas com chave de servidor MCP externo guardada, e quantas pessoas podiam ler a cifra.
begin read only;
select o.id, (select count(*) from public.user_organizations u where u.organization_id = o.id and u.revoked_at is null) pessoas
  from public.organizations o where o.mcp_externo_chave_encrypted is not null;
-- Privilégio hoje (true = a sessão lê a chave cifrada; depois da 1317, false).
select has_column_privilege('authenticated','public.organizations','mcp_externo_chave_encrypted','select') sessao_le_a_chave;
rollback;
