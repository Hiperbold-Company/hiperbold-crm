-- manifest: o aviso de negócio parado passa a carregar QUAIS negócios o geraram (oficial #5238): `agent_inbox_items.negocios jsonb not null default '[]'` guarda só os ids; nome e etapa são lidos na hora, com o acesso de quem lê.
--
-- 1289: Só o id: a anonimização da LGPD não alcança jsonb gravado, e um nome aqui sobreviveria ao pedido do
-- titular. Coluna com default constante: o Postgres não reescreve a tabela.
-- Desfazer: alter table public.agent_inbox_items drop column negocios (depois de voltar o app).
-- Prova: tests/invariants/central-avisos-destinos-rls.test.ts e lib/ai/inbox-destino.test.ts.

do $hb_1289$
begin
  perform set_config('lock_timeout', '3s', true);
  alter table public.agent_inbox_items
    add column if not exists negocios jsonb not null default '[]'::jsonb;
end
$hb_1289$;

comment on column public.agent_inbox_items.negocios is
  'Ids dos negócios citados por um aviso da Central, no formato [{id}]. SÓ o id: nome e etapa são lidos ao vivo (crm_leads.title + crm_stages.name), porque a anonimização da LGPD não alcança jsonb gravado. Vazio quando o aviso não cita negócio.';

notify pgrst, 'reload schema';
