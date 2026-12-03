-- manifest: **A agenda do celular não recria o contato que o titular pediu para apagar (porte do oficial 9321, #3432).** `fn_titulares_apagados_a_pedido(p_org uuid, p_telefones text[]) returns text[]` responde em LOTE, numa consulta, quais telefones têm marca de apagamento (`lgpd_marcas_de_apagamento`), com a mesma régua da unitária `fn_titular_apagado_a_pedido` (variantes + HMAC com o sal da marca). Usada pela "Sincronizar agenda do celular" antes de qualquer escrita, com falha fechada. Invoker, `execute` só para `service_role` (revogado de public, anon e authenticated). Aditiva e idempotente; apêndice idêntico no `baseline.sql`, antes da VARREDURA anon.

-- A pergunta "este número foi apagado a pedido?" em LOTE (porte do oficial 9321, #3432).
--
-- A pergunta unitária (`fn_titular_apagado_a_pedido`) serve ao importador de
-- histórico e à agenda do app pelo canal oficial, onde chega um número por vez.
-- A "Sincronizar agenda do celular" entrega até 1.000 números de uma vez e não
-- perguntava nada: a anonimização zera o telefone da ficha, a pré-leitura não a
-- encontrava e `fn_upsert_wa_contact` recriava o contato com o número e o nome
-- salvos no aparelho, desfazendo o pedido do titular. Esta função responde o
-- lote numa consulta só, com a MESMA comparação da unitária (variantes do nono
-- dígito, HMAC contra o sal de cada marca), e devolve só os telefones marcados
-- — o que o chamador já tinha; nenhum dado novo sai daqui.
--
-- Invoker como a irmã (quem chama é o servidor, com o cliente de serviço);
-- EXECUTE só para `service_role`, revogado das duas origens (public/anon) e de
-- `authenticated`.
create or replace function public.fn_titulares_apagados_a_pedido(
  p_org uuid,
  p_telefones text[]
)
returns text[] language sql stable
set search_path = public, extensions, pg_temp as $$
  select coalesce(array_agg(t.telefone), '{}'::text[])
    from unnest(coalesce(p_telefones, '{}'::text[])) as t(telefone)
   where t.telefone is not null
     and exists (
       select 1
         from public.lgpd_marcas_de_apagamento m
        where m.organization_id = p_org
          and m.marca_telefone is not null
          and exists (
            select 1
              from unnest(public.fn_telefone_variantes(t.telefone)) as v(digitos)
             where m.marca_telefone = hmac(convert_to(v.digitos, 'UTF8'), m.sal, 'sha256')
          )
     );
$$;

revoke execute on function public.fn_titulares_apagados_a_pedido(uuid, text[]) from public, anon, authenticated;
grant execute on function public.fn_titulares_apagados_a_pedido(uuid, text[]) to service_role;

notify pgrst, 'reload schema';
