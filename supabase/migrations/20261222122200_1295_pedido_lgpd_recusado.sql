-- manifest: O pedido LGPD pode ser recusado: o CHECK de `lgpd_requests.status` aceita `refused`, estado final gravado pela rota de recusa (só admin, motivo obrigatório, auditoria `lgpd.request_refused`). Antes, um pedido que não procede só podia ser aprovado, o que apaga dados, ou ficar cobrando prazo. Sem dado a corrigir e sem função.

-- O pedido LGPD pode ser RECUSADO com motivo. O CHECK de `lgpd_requests.status`
-- passa a aceitar `refused`, gravado pela rota `/lgpd/requests/[id]/refuse`.
--
-- Drop e add dentro de um bloco DO: a reaplicação do baseline roda SEM
-- `ON_ERROR_STOP`, e um drop solto seguido de um add que falhasse deixaria a
-- tabela sem guarda. No bloco, a falha do add desfaz o drop junto.

do $$
begin
  if not exists (
    select 1
      from pg_constraint
     where conrelid = 'public.lgpd_requests'::regclass
       and conname = 'lgpd_requests_status_check'
       and pg_get_constraintdef(oid) like '%''refused''%'
  ) then
    alter table public.lgpd_requests drop constraint if exists lgpd_requests_status_check;
    alter table public.lgpd_requests add constraint lgpd_requests_status_check
      check (status = any (array['received'::text, 'processing'::text, 'completed'::text,
                                 'failed'::text, 'expired'::text, 'pending_review'::text,
                                 'refused'::text]));
  end if;
end
$$;
