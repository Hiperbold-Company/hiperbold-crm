-- manifest: a proposta de retomar contato (`crm_lead_reactivations`) deixa de ficar pendente quando o negócio fecha por qualquer caminho (quadro, lote, automação, API): gatilho AFTER UPDATE em `crm_leads`, só na passagem de aberto para ganho ou perdido (oficial #6716).
--
-- 1288: Um gatilho, e não uma chamada em cada caminho: o arrasto, o lote e o `moveLeadHandler` são
-- escritores diferentes da mesma tabela, e todo caminho de fecho futuro também passa por aqui.
--
-- `stage_id` está no `UPDATE OF` de propósito: os caminhos reais gravam só a etapa, e quem troca o
-- `status` é o gatilho BEFORE `trg_crm_lead_close_on_stage`. `UPDATE OF` olha as colunas do comando,
-- não o valor que o NEW recebeu. O `WHEN` é a passagem aberto para ganho/perdido: registrar uma venda
-- que NÃO fecha o negócio não dispara, e reabrir não ressuscita nada.
--
-- Trava: `create or replace trigger` pega SHARE ROW EXCLUSIVE em `crm_leads` por um instante, sem ler a
-- tabela, e desiste em 3 s se não conseguir. Só mexe no futuro: nenhuma linha muda ao aplicar.
-- Desfazer: drop trigger trg_crm_leads_encerra_reativacao_no_fecho on public.crm_leads.
-- Prova: tests/invariants/reativacao-encerra-no-fecho-do-negocio.test.ts.

create or replace function public.fn_encerra_reativacao_no_fecho_do_negocio()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $fn$
begin
  update public.crm_lead_reactivations
     set status = 'expired',
         decided_at = now()
   where organization_id = new.organization_id
     and lead_id = new.id
     and status = 'pending';
  return null;
end
$fn$;

revoke execute on function public.fn_encerra_reativacao_no_fecho_do_negocio() from public, anon, authenticated;

do $hb_1288$
begin
  perform set_config('lock_timeout', '3s', true);
  create or replace trigger trg_crm_leads_encerra_reativacao_no_fecho
    after update of status, stage_id on public.crm_leads
    for each row
    when (old.status = 'open' and new.status in ('won', 'lost'))
    execute function public.fn_encerra_reativacao_no_fecho_do_negocio();
end
$hb_1288$;
