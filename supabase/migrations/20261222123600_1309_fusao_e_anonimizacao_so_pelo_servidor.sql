-- manifest: A união de fichas e a marca de anonimizado de um contato (`is_merged_into`, `merged_at`, `is_anonymized`, `anonymized_at`) passam a ser gravadas só pelo servidor: gatilho recusa a sessão. A fusão, o botão de anonimizar e o worker seguem iguais.

-- A policy de `contacts` pede só `agent`, e a anonimização segue as fichas unidas: quem
-- grava a união escolhe quem é apagado junto. Os únicos escritores legítimos são
-- `fn_mesclar_contatos` (gerente, com auditoria) e `fn_lgpd_cascade_redact_contact` (pelo
-- botão ou pela chave de serviço), as duas `security definer`. Mesmo molde de
-- `fn_contacts_carteira_so_pelo_servidor` (0622). Nenhuma linha existente muda.

create or replace function public.fn_contacts_fusao_e_anonimizacao_so_pelo_servidor()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
begin
  -- INVOKER de propósito: `current_user` é quem escreve. A função `security definer` (dono)
  -- e a chave de serviço passam; o alvo é a sessão.
  if current_user not in ('authenticated', 'anon') then
    return new;
  end if;
  if tg_op = 'INSERT' then
    if new.is_merged_into is null and new.merged_at is null
       and new.is_anonymized is not true and new.anonymized_at is null then
      return new;
    end if;
  elsif new.is_merged_into is not distinct from old.is_merged_into
     and new.merged_at is not distinct from old.merged_at
     and new.is_anonymized is not distinct from old.is_anonymized
     and new.anonymized_at is not distinct from old.anonymized_at then
    return new;
  end if;
  raise exception 'contacts_fusao_e_anonimizacao_so_pelo_servidor'
    using errcode = '42501',
          detail = 'A fusão é gravada por fn_mesclar_contatos e a anonimização por fn_lgpd_anonymize_contact, nunca pela sessão.';
end;
$$;
revoke execute on function public.fn_contacts_fusao_e_anonimizacao_so_pelo_servidor() from public, anon, authenticated;

drop trigger if exists trg_contacts_fusao_e_anonimizacao_so_pelo_servidor on public.contacts;
create trigger trg_contacts_fusao_e_anonimizacao_so_pelo_servidor
  before insert or update on public.contacts
  for each row execute function public.fn_contacts_fusao_e_anonimizacao_so_pelo_servidor();

notify pgrst, 'reload schema';
