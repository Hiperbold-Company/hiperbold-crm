\set ON_ERROR_STOP on
-- Desfaz a 1315: volta à leitura por organização.
drop policy if exists agent_case_events_segue_o_caso on public.agent_case_events;
drop policy if exists crm_proposals_segue_o_negocio_ou_a_conversa on public.crm_proposals;
drop policy if exists crm_proposal_items_segue_a_proposta on public.crm_proposal_items;
drop policy if exists "propostas: leitura por organizacao" on storage.objects;
create policy "propostas: leitura por organizacao" on storage.objects
  for select using (
    bucket_id = 'propostas'
    and (split_part(name, '/', 1))::uuid in (select public.fn_user_org_ids())
  );
notify pgrst, 'reload schema';
