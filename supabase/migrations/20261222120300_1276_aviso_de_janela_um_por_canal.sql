-- manifest: **O aviso de respostas esperando a janela de envio abrir não abre em dobro.** Índice único parcial por canal em `agent_inbox_items`; cópias abertas repetidas são resolvidas antes (fica a mais antiga). Idempotente; espelho no apêndice do baseline.

with repetidas as (
  select id,
         row_number() over (partition by organization_id, ref_id order by created_at asc, id asc) as ordem
    from public.agent_inbox_items
   where status = 'open'
     and ref_kind = 'janela_de_envio_fechada'
)
update public.agent_inbox_items i
   set status = 'resolved',
       resolved_at = now()
  from repetidas r
 where i.id = r.id
   and r.ordem > 1;

create unique index if not exists agent_inbox_janela_fechada_aberto_unico
  on public.agent_inbox_items (organization_id, ref_id)
  where status = 'open' and ref_kind = 'janela_de_envio_fechada';
