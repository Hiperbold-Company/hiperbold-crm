-- manifest: definir a carteira do contato não tira mais a conversa do colega que a assumiu enquanto a função rodava; e a integração que entrega a conversa preenche a carteira vazia só se a conversa ainda for do destinatário
-- Definir a carteira do contato leva junto as conversas dele sem dono e as do dono
-- anterior. A função listava essas conversas e só depois as passava, sem dizer qual
-- dono tinha lido: um colega que assumisse a conversa nesse intervalo a perdia.
-- Agora o dono lido segue para `fn_conversation_assign` com a trava de dono esperado.
-- Conversa que mudou de mão fica com quem a assumiu, e o laço continua.
-- Nenhum dado muda. O resto da função é a definição da 1322, sem alteração.
--
-- Ordem: aplicar a 1322 e depois a 1324. Para desfazer, a 1324 e depois a 1322.
--
-- A guarda e as funções num comando só: sem a 1322 nada muda, mesmo com o psql seguindo
-- depois do erro.
do $hb_1324$
begin
  if to_regprocedure('public.fn_pode_receber_atendimento(uuid,uuid)') is null then
    raise exception 'A 1322 não está aplicada: aplique a 1322 antes da 1324.';
  end if;

create or replace function public.fn_definir_carteira_do_cliente(
  p_org uuid,
  p_actor uuid,
  p_contact uuid,
  p_dono uuid,
  p_origem text default 'manual'
)
returns uuid
language plpgsql
security definer
set search_path = pg_temp
as $$
declare
  v_ator uuid := p_actor;
  v_papel text;
  v_dono_papel text;
  v_contato_org uuid;
  v_origem text := coalesce(p_origem, 'manual');
  v_anterior uuid;
  v_conversa uuid;
  v_dono_lido uuid;
  v_dono_atual uuid;
begin
  if v_origem not in ('manual', 'importacao', 'atribuicao_automatica', 'automacao') then
    raise exception 'carteira_origem_invalida' using errcode = '22023';
  end if;
  if v_ator is null then
    -- #3514: sem ator humano, quem grava é o SISTEMA — e só ele. A automação
    -- não tem sessão; o que a identifica é a origem `automacao`, que a função
    -- recusa a quem chega com ator (senão a origem do sistema virava um rótulo
    -- que qualquer manager escolhia para esconder o próprio ato).
    if v_origem <> 'automacao' then
      raise exception 'carteira_sem_ator' using errcode = '42501';
    end if;
  end if;
  if p_org is null or p_contact is null then
    raise exception 'carteira_parametro_invalido' using errcode = '22023';
  end if;

  if v_ator is not null then
    -- Quem muda: `agent`+ da MESMA organização (e membro aceito, não revogado).
    -- #3746: o Atendente entrou nesta porta, mas com ESCOPO DE POSSE — o papel
    -- sozinho não distingue "meu cliente" de "cliente do colega", e liberar o
    -- papel seco deixaria qualquer Atendente se pôr como dono do cliente de
    -- outro e levar o negócio seguinte no nome errado (o defeito do #2591).
    select uo.role into v_papel
      from public.user_organizations uo
     where uo.user_id = v_ator
       and uo.organization_id = p_org
       and uo.accepted_at is not null
       and uo.revoked_at is null;
    if v_papel is null or v_papel not in ('agent', 'manager', 'admin') then
      raise exception 'carteira_permissao_negada'
        using errcode = '42501',
              detail = 'Só atendente, manager e admin definem a carteira do cliente.';
    end if;
    if v_papel = 'agent' then
      -- A POSSE, conferida AQUI e não só na rota: esta é a porta ÚNICA de
      -- gravação (`trg_contacts_carteira_so_pelo_servidor` recusa a sessão), e
      -- um chamador novo não pode nascer sem a régua. Doc 250, escolha 1-B:
      --   • o contato já está na carteira dele → passa (pode passar adiante);
      --   • conversa do contato atribuída a ele + contato SEM dono → passa;
      --   • conversa com ele + contato na carteira de OUTRO →
      --     `carteira_permissao_negada`: tirar o cliente de um colega segue
      --     sendo do gerente (a regra do #2591 — o rodízio não leva a venda
      --     de quem atende o cliente);
      --   • nenhuma das duas → `carteira_fora_da_posse`.
      -- A rota traduz as duas recusas em 403.
      select c.carteira_user_id into v_dono_atual
        from public.contacts c
       where c.id = p_contact
         and c.organization_id = p_org;
      if v_dono_atual is distinct from v_ator then
        if not exists (
             select 1
               from public.conversations cv
              where cv.organization_id = p_org
                and cv.contact_id = p_contact
                and cv.assigned_to_user_id = v_ator
           ) then
          raise exception 'carteira_fora_da_posse'
            using errcode = '42501',
                  detail = 'O atendente só muda a carteira do cliente que já está com ele: contato na carteira dele, ou conversa atribuída a ele com o contato sem dono.';
        end if;
        if v_dono_atual is not null then
          raise exception 'carteira_permissao_negada'
            using errcode = '42501',
                  detail = 'O cliente está na carteira de outro vendedor: só manager e admin tiram o cliente da carteira de um colega.';
        end if;
      end if;
    end if;
    if v_origem = 'automacao' then
      raise exception 'carteira_origem_invalida'
        using errcode = '22023',
              detail = 'A origem automacao é do servidor, sem ator: quem chama com ator grava manual ou atribuicao_automatica.';
    end if;
  end if;

  select c.organization_id, c.carteira_user_id into v_contato_org, v_anterior
    from public.contacts c
   where c.id = p_contact;
  if v_contato_org is null then
    raise exception 'carteira_contato_nao_encontrado' using errcode = '22023';
  end if;
  if v_contato_org <> p_org then
    raise exception 'carteira_contato_de_outra_organizacao' using errcode = '42501';
  end if;

  if p_dono is not null then
    -- Quem CONTA: membro ativo da mesma org com papel de trabalho. `viewer` e
    -- membro revogado não contam — o cliente volta ao fluxo normal.
    select uo.role into v_dono_papel
      from public.user_organizations uo
     where uo.user_id = p_dono
       and uo.organization_id = p_org
       and uo.accepted_at is not null
       and uo.revoked_at is null;
    if v_dono_papel is null or v_dono_papel not in ('agent', 'manager', 'admin') then
      raise exception 'carteira_dono_invalido'
        using errcode = '22023',
              detail = 'O dono precisa ser membro ativo da mesma organização com papel agent, manager ou admin.';
    end if;
    if p_dono is distinct from v_anterior
       and not public.fn_pode_receber_atendimento(p_org, p_dono) then
      raise exception 'carteira_dono_invalido'
        using errcode = '22023',
              detail = 'recebe_atendimento_desligado';
    end if;
  end if;

  update public.contacts
     set carteira_user_id = p_dono,
         carteira_origem = case when p_dono is null then null else v_origem end,
         carteira_definida_em = case when p_dono is null then null else now() end,
         updated_at = now()
   where id = p_contact
     and organization_id = p_org;

  -- Os negócios ABERTOS sem dono do contato vão para o dono da carteira; os que
  -- já têm dono não mudam (ninguém perde carteira por causa de uma carteira).
  if p_dono is not null then
    update public.crm_leads
       set owner_user_id = p_dono,
           owner_kind = 'user',
           assigned_at = coalesce(assigned_at, now())
     where organization_id = p_org
       and contact_id = p_contact
       and status = 'open'
       and owner_user_id is null
       and owner_agent_id is null;

    -- ─── #3642: a carteira leva as conversas abertas ─────────────────────────
    -- Só as que estavam com o dono ANTERIOR da carteira (ou sem dono): conversa
    -- que já é de outra pessoa não é roubada por uma troca de carteira. Passa
    -- pela MESMA porta da transferência, então a conversa, o evento na linha do
    -- tempo e o número do vendedor andam juntos — e `reason` fica no vocabulário
    -- fechado da tabela de eventos ('transfer').
    if p_dono is distinct from v_anterior then
      for v_conversa, v_dono_lido in
        select c.id, c.assigned_to_user_id
          from public.conversations c
         where c.organization_id = p_org
           and c.contact_id = p_contact
           and c.status in ('open', 'pending', 'claimed', 'ai_handling')
           and (c.assigned_to_user_id is null or c.assigned_to_user_id = v_anterior)
           -- Doc 237, escolha 3-B: a conversa que a IA está atendendo fica com a
           -- IA. Quem diz isso é `comando_da_conversa` (a mesma regra da tela e
           -- do motor), não o status: a IA atende conversa `open` sem dono, e
           -- `ai_handling` quase não é escrito. Passá-la aqui a deixaria
           -- "assumida" e a IA calada sem prazo. Quando a IA passar a conversa
           -- para humano, o dono da carteira já é o vendedor novo.
           and public.comando_da_conversa(c) <> 'automatico'
         order by c.id
      loop
        -- O dono lido acima viaja com a passagem (1324). Se um colega assumiu a
        -- conversa depois da leitura, a função devolve zero linhas e ela fica com ele.
        perform public.fn_conversation_assign(
          p_org, v_conversa, p_dono, 'transfer', v_dono_lido, true);
      end loop;
    end if;
  end if;

  return p_dono;
end;
$$;

revoke execute on function public.fn_definir_carteira_do_cliente(uuid, uuid, uuid, uuid, text)
  from public, anon, authenticated;
grant execute on function public.fn_definir_carteira_do_cliente(uuid, uuid, uuid, uuid, text)
  to service_role;

-- A integração entrega a conversa e o contato sem carteira passa a ser de quem a recebeu.
-- Uma chave de API atribui numa requisição e preenche a carteira em outra: no meio, um
-- colega pode assumir a conversa. Aqui a conversa é travada e conferida na MESMA transação
-- em que a carteira é gravada; se ela já não é do destinatário, nada muda (null).
--
-- Ordem das travas: contato, depois as conversas dele por id, a mesma do laço de
-- `fn_definir_carteira_do_cliente`. Ela AINDA se cruza com `fn_conversation_assign`, que
-- trava a conversa pedida e só depois a que continua no número do dono novo, fora da ordem
-- de id. Aí o Postgres encerra uma das duas com 40P01; quando é esta, quem chama tenta de
-- novo uma vez (`lib/carteira/preenche-ao-assumir.ts`).
create or replace function public.fn_carteira_vazia_ao_destinatario(
  p_org uuid,
  p_conversation uuid,
  p_destinatario uuid
)
returns uuid
language plpgsql
security definer
set search_path = pg_temp
as $$
declare
  v_contato uuid;
  v_tipo text;
begin
  if p_org is null or p_conversation is null or p_destinatario is null then
    raise exception 'carteira_parametro_invalido' using errcode = '22023';
  end if;

  select cv.contact_id into v_contato
    from public.conversations cv
   where cv.id = p_conversation
     and cv.organization_id = p_org;
  if v_contato is null then
    return null;
  end if;

  select c.kind into v_tipo
    from public.contacts c
   where c.id = v_contato
     and c.organization_id = p_org
   for update;
  if not found or v_tipo = 'whatsapp_group' then
    return null;
  end if;

  perform 1
     from public.conversations cv
    where cv.organization_id = p_org
      and cv.contact_id = v_contato
      and (cv.id = p_conversation or cv.status in ('open', 'pending', 'claimed', 'ai_handling'))
    order by cv.id
      for no key update;

  -- Relida depois das travas: contato e dono são os de agora, e não mudam até o fim.
  if not exists (
       select 1
         from public.conversations cv
        where cv.id = p_conversation
          and cv.organization_id = p_org
          and cv.contact_id = v_contato
          and cv.assigned_to_user_id = p_destinatario
     ) then
    return null;
  end if;

  return public.fn_assumir_carteira_vazia(p_org, p_destinatario, v_contato);
end;
$$;

revoke execute on function public.fn_carteira_vazia_ao_destinatario(uuid, uuid, uuid)
  from public, anon, authenticated;
-- agent_worker (bypassrls) ganharia execute na função nova por alter default privileges.
if exists (select 1 from pg_roles where rolname = 'agent_worker') then
  execute 'revoke execute on function public.fn_carteira_vazia_ao_destinatario(uuid, uuid, uuid) from agent_worker';
end if;
grant execute on function public.fn_carteira_vazia_ao_destinatario(uuid, uuid, uuid)
  to service_role;
end
$hb_1324$;

notify pgrst, 'reload schema';
