-- manifest: assumir a conversa dá carteira só ao cliente ainda sem dono, com a linha do contato travada na mesma transação (fn_assumir_carteira_vazia): dois assumir simultâneos não sobrescrevem o dono
--
-- ---- assumir a conversa dá carteira SÓ ao cliente ainda sem dono, sem corrida (migration 1246) ----
-- `preencherCarteiraVaziaAoAssumir` lia o contato e, numa segunda requisição,
-- chamava `fn_definir_carteira_do_cliente`. Dois "assumir" do mesmo cliente
-- (duas conversas, dois números) liam "sem dono" juntos; com papel manager o
-- segundo sobrescrevia o primeiro — a função nunca devia tirar cliente de
-- ninguém. Aqui a leitura e a escrita ficam na MESMA transação, com a linha do
-- contato travada (`for update`): o segundo espera, vê o dono e não faz nada.
-- A escrita continua sendo a porta única (`fn_definir_carteira_do_cliente`),
-- com a régua de posse dela. Devolve o dono gravado, ou null quando não gravou.
-- `search_path = pg_temp` (corpo todo qualificado): é o que o bloco da 1008 grava
-- num `''`, então instalação e cadeia chegam à mesma função.
create or replace function public.fn_assumir_carteira_vazia(
  p_org uuid,
  p_actor uuid,
  p_contact uuid
)
returns uuid
language plpgsql
security definer
set search_path = pg_temp
as $$
declare
  v_dono uuid;
  v_pessoal boolean;
  v_mesclado uuid;
begin
  if p_org is null or p_actor is null or p_contact is null then
    raise exception 'carteira_parametro_invalido' using errcode = '22023';
  end if;

  select c.carteira_user_id, c.is_personal, c.is_merged_into
    into v_dono, v_pessoal, v_mesclado
    from public.contacts c
   where c.id = p_contact
     and c.organization_id = p_org
   for update;

  if not found then
    return null;
  end if;
  if v_dono is not null or coalesce(v_pessoal, false) or v_mesclado is not null then
    return null;
  end if;

  return public.fn_definir_carteira_do_cliente(p_org, p_actor, p_contact, p_actor, 'manual');
end;
$$;

revoke execute on function public.fn_assumir_carteira_vazia(uuid, uuid, uuid)
  from public, anon, authenticated;
grant execute on function public.fn_assumir_carteira_vazia(uuid, uuid, uuid)
  to service_role;

