\set ON_ERROR_STOP on
-- SÓ LEITURA (item F). Tokens ativos que hoje configuram a IA só com mcp:* e parariam se config:* fosse exigido.
begin read only;
select organization_id, id, name, last_used_at, expires_at, scopes
  from public.api_tokens
 where revoked_at is null and (expires_at is null or expires_at > now())
   and ((scopes ? 'role:admin' and scopes ? 'mcp:write' and not scopes ? 'config:write')
     or ((scopes ? 'role:admin' or scopes ? 'role:manager') and scopes ? 'mcp:read' and not scopes ? 'config:read'))
 order by last_used_at desc nulls last;
rollback;
