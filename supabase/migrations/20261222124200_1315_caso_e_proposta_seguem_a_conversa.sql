-- manifest: **Andamento do caso e proposta seguem a visibilidade da conversa e do negócio.** O atendente que só vê os próprios atendimentos deixa de ler, direto no banco, o andamento de caso e a proposta (com os itens) de cliente que não está à vista dele; o PDF guardado da proposta sai só pelo servidor. Gerente, administrador e observador continuam vendo tudo. Os avisos da Central são a 1316.
--
-- Adaptação de parte da migration 9793 do oficial. `agent_cases` já segue a conversa desde a 0939.
-- PODE SER APLICADA COM O CÓDIGO ANTERIOR (2.35.5) NO AR.
-- Policies RESTRITIVAS: somam às de organização e papel que cada tabela já tem. Os `exists` rodam com a RLS da
-- tabela de dentro. O service role não passa por aqui. Quem vê a organização inteira sai na primeira condição,
-- calculada uma vez por consulta.

do $hb_1315_casos$
begin
  perform set_config('lock_timeout', '3s', true);
  drop policy if exists agent_case_events_segue_o_caso on public.agent_case_events;
  create policy agent_case_events_segue_o_caso on public.agent_case_events
    as restrictive for select to authenticated
    using (
      organization_id in (select public.fn_orgs_com_visao_total())
      or exists (
        select 1 from public.agent_cases k
         where k.id = agent_case_events.case_id
           and k.organization_id = agent_case_events.organization_id));
end
$hb_1315_casos$;

-- Proposta: basta enxergar o negócio OU a conversa. A que não tem nenhum dos dois é da organização.
do $hb_1315_propostas$
begin
  perform set_config('lock_timeout', '3s', true);
  drop policy if exists crm_proposals_segue_o_negocio_ou_a_conversa on public.crm_proposals;
  create policy crm_proposals_segue_o_negocio_ou_a_conversa on public.crm_proposals
    as restrictive for all to authenticated
    using (
      organization_id in (select public.fn_orgs_com_visao_total())
      or (lead_id is null and conversation_id is null)
      or exists (
        select 1 from public.crm_leads l
         where l.id = crm_proposals.lead_id
           and l.organization_id = crm_proposals.organization_id)
      or exists (
        select 1 from public.conversations c
         where c.id = crm_proposals.conversation_id
           and c.organization_id = crm_proposals.organization_id))
    with check (
      organization_id in (select public.fn_orgs_com_visao_total())
      or (lead_id is null and conversation_id is null)
      or exists (
        select 1 from public.crm_leads l
         where l.id = crm_proposals.lead_id
           and l.organization_id = crm_proposals.organization_id)
      or exists (
        select 1 from public.conversations c
         where c.id = crm_proposals.conversation_id
           and c.organization_id = crm_proposals.organization_id));
end
$hb_1315_propostas$;

do $hb_1315_itens$
begin
  perform set_config('lock_timeout', '3s', true);
  drop policy if exists crm_proposal_items_segue_a_proposta on public.crm_proposal_items;
  create policy crm_proposal_items_segue_a_proposta on public.crm_proposal_items
    as restrictive for all to authenticated
    using (
      organization_id in (select public.fn_orgs_com_visao_total())
      or exists (
        select 1 from public.crm_proposals p
         where p.id = crm_proposal_items.proposal_id
           and p.organization_id = crm_proposal_items.organization_id))
    with check (
      organization_id in (select public.fn_orgs_com_visao_total())
      or exists (
        select 1 from public.crm_proposals p
         where p.id = crm_proposal_items.proposal_id
           and p.organization_id = crm_proposal_items.organization_id));
end
$hb_1315_itens$;

-- O PDF sai pelo servidor, que assina o endereço (`lib/propostas/storage.ts`): o bucket fica sem leitura da sessão.
do $hb_1315_pdf$
begin
  perform set_config('lock_timeout', '3s', true);
  drop policy if exists "propostas: leitura por organizacao" on storage.objects;
end
$hb_1315_pdf$;

notify pgrst, 'reload schema';
