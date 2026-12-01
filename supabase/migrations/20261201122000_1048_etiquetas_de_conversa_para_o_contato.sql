-- manifest: **No chat, a etiqueta vai para o contato (fork Hiperbold, decisão de 01/12/2026).** Uma vez por instalação, copia para `contacts.tags` as etiquetas de `conversations.tags` do mesmo contato e da mesma organização (união normalizada como a 0335, sem repetir, até o teto de 20 da caixa do contato), sem apagar `conversations.tags` e sem disparar `contact.tag_added`. Pula contato de grupo, anonimizado ou mesclado. A trava é um marcador no catálogo: o COMMENT `[copia_1048_feita]` da função sem efeito `public.fn_marca_1048_etiquetas_levadas()`, gravado no mesmo `do` da cópia (padrão da 1046); a linha de `api_audit_log` da rodada é só informação. Espelho no apêndice do `supabase/baseline.sql`.
--
-- POR QUÊ. Havia três caixas de etiqueta: `contacts.tags`, `crm_leads.tags` e `conversations.tags`
-- (0033). No painel do chat a caixa aberta era a da conversa, e quem marcava "time interno" ali gravava
-- só em `conversations.tags` — que nenhuma automação (visual ou regra antiga) lê. A tela passou a
-- tratar a caixa principal como a da PESSOA (`contacts.tags`); esta migração leva o que já foi marcado
-- nas conversas para o contato, para o operador não ter de repetir à mão.
--
-- O QUE FAZ, contato por contato:
--   * candidatas: as etiquetas de toda conversa NÃO-grupo do contato, com `conversations.organization_id`
--     igual a `contacts.organization_id` (nunca atravessa organização);
--   * normaliza com a MESMA expressão da 0335 e de `normalizarTag` (`left(lower(btrim(x)), 40)`),
--     descarta vazio e o que o contato já tem (comparando também normalizado);
--   * acrescenta NO FIM de `contacts.tags`, na ordem da primeira aparição (conversa mais antiga
--     primeiro, depois a posição na lista) — nunca reescreve nem reordena o que o contato já tinha;
--   * respeita o teto de 20 etiquetas da caixa do contato (`LIMITE_DE_TAGS` de
--     `components/inbox/ContactTagsEditor.tsx`, o mesmo corte da importação por CSV). O que não couber
--     NÃO é cortado em silêncio: fica na conversa, onde já estava, e a contagem sai num `raise notice`
--     e no `metadata` da linha de auditoria da rodada;
--   * UPDATE só no contato que ganha alguma etiqueta (sem tocar `updated_at` de quem não muda).
--
-- O QUE NÃO FAZ:
--   * NÃO apaga nem altera `conversations.tags`: a etiqueta "só desta conversa" continua existindo.
--   * NÃO toca contato de grupo (`kind = 'whatsapp_group'`) nem conversa `is_group`: grupo nunca entra
--     em automação. Nem contato anonimizado (`is_anonymized`, LGPD; o `trg_contact_redaction_lock` ainda
--     disputaria trava) nem mesclado (`is_merged_into`, linha morta).
--   * NÃO grava em `event_log` nem chama `emit_event`, e portanto NÃO dispara automação: seria um disparo
--     em massa de `contact.tag_added` sobre etiquetas antigas. `contact.tag_added` só sai do handler da
--     API (`app/api/v1/contacts/_handler.ts`); nenhum trigger de `contacts` emite evento ao mudar `tags`.
--
-- UMA VEZ POR INSTALAÇÃO. O `update.sh` reaplica o baseline inteiro em toda atualização. Sem trava, a
-- cópia rodaria de novo a cada versão: a etiqueta marcada de propósito em "só desta conversa" subiria
-- para o contato, e a etiqueta que alguém tirou do contato voltaria.
--
-- A trava NÃO é linha de `api_audit_log`: o expurgo da auditoria (`fn_expurgar_auditoria_vencida`)
-- apaga por `created_at`, e a cópia voltaria depois da retenção. É um marcador no CATÁLOGO, como a
-- 1046: a função sem efeito `public.fn_marca_1048_etiquetas_levadas()` (ninguém a chama; existe só
-- para guardar a marca) leva no COMMENT o texto `[copia_1048_feita]`, gravado DENTRO do mesmo `do` da
-- cópia — cópia e marcador caem ou ficam juntos, mesmo com o `update.sh` sem `ON_ERROR_STOP`. A
-- função é criada antes, sem comentário; `create or replace` preserva o comentário, então a próxima
-- passada pula a cópia. O comentário dessa função só é escrito aqui — um `comment on function`
-- solto apagaria o marcador. Banco novo grava o marcador com zero contatos e nunca copia nada.
-- A linha `contact.etiquetas_da_conversa_levadas_ao_contato` em `api_audit_log` registra as
-- contagens da rodada; é informação, não guarda.

-- Efeito colateral conhecido: copiar a etiqueta `cliente` para um contato em que a regra "cliente pela
-- agenda" é dona da etiqueta (`client_tag_by_system` não nulo) faz o `trg_contato_colunas_de_cliente`
-- (0262) passar a etiqueta para a mão humana — o mesmo que acontece quando alguém a põe pela tela.
--
-- Portável: sem BEGIN/COMMIT, sem tabela temporária. A única função nova é o marcador, sem efeito,
-- sem EXECUTE para ninguém do PostgREST.

create or replace function public.fn_marca_1048_etiquetas_levadas()
  returns void
  language sql
  set search_path = public, pg_temp
  as 'select null';
revoke execute on function public.fn_marca_1048_etiquetas_levadas() from public, anon, authenticated, service_role;

do $hb_1048$
declare
  c_marca constant text := 'contact.etiquetas_da_conversa_levadas_ao_contato';
  c_teto constant integer := 20;
  v_contatos integer := 0;
  v_etiquetas integer := 0;
  v_fora integer := 0;
  v_contatos_no_teto integer := 0;
begin
  if coalesce(obj_description('public.fn_marca_1048_etiquetas_levadas()'::regprocedure, 'pg_proc'), '')
     like '%[copia_1048_feita]%'
  then
    return;
  end if;

  with crua as (
    select ct.id as contact_id,
           ct.organization_id,
           left(lower(btrim(u.x)), 40) as tag,
           cv.created_at,
           cv.id as conversation_id,
           u.ord
      from public.conversations cv
      join public.contacts ct
        on ct.id = cv.contact_id
       and ct.organization_id = cv.organization_id
      cross join lateral unnest(cv.tags) with ordinality as u(x, ord)
     where cv.tags is not null
       and cardinality(cv.tags) > 0
       and cv.is_group = false
       and ct.kind <> 'whatsapp_group'
       and ct.is_anonymized = false
       and ct.is_merged_into is null
  ),
  novas as (
    select distinct on (cr.contact_id, cr.tag)
           cr.contact_id, cr.organization_id, cr.tag, cr.created_at, cr.conversation_id, cr.ord
      from crua cr
      join public.contacts ct on ct.id = cr.contact_id
     where cr.tag <> ''
       and not exists (
         select 1 from unnest(ct.tags) as y(x)
          where left(lower(btrim(y.x)), 40) = cr.tag
       )
     order by cr.contact_id, cr.tag, cr.created_at, cr.conversation_id, cr.ord
  ),
  numeradas as (
    select n.contact_id, n.organization_id, n.tag,
           row_number() over (
             partition by n.contact_id
             order by n.created_at, n.conversation_id, n.ord
           ) as pos,
           greatest(c_teto - cardinality(ct.tags), 0) as vagas
      from novas n
      join public.contacts ct on ct.id = n.contact_id
  ),
  entram as (
    select contact_id, organization_id, array_agg(tag order by pos) as acrescentar
      from numeradas
     where pos <= vagas
     group by contact_id, organization_id
  ),
  atualizados as (
    update public.contacts c
       set tags = c.tags || e.acrescentar
      from entram e
     where c.id = e.contact_id
       and c.organization_id = e.organization_id
    returning c.id, cardinality(e.acrescentar) as n
  )
  select (select count(*) from atualizados),
         (select coalesce(sum(n), 0) from atualizados),
         (select count(*) from numeradas where pos > vagas),
         (select count(distinct contact_id) from numeradas where pos > vagas)
    into v_contatos, v_etiquetas, v_fora, v_contatos_no_teto;

  insert into public.api_audit_log (organization_id, action, resource_type, metadata, bypassed_rls)
  values (null, c_marca, 'contacts',
          jsonb_build_object(
            'contatos_atualizados', v_contatos,
            'etiquetas_copiadas', v_etiquetas,
            'etiquetas_que_ficaram_na_conversa', v_fora,
            'contatos_no_teto', v_contatos_no_teto,
            'teto', c_teto),
          true);

  -- A TRAVA: no mesmo `do` da cópia (ver o cabeçalho).
  execute format('comment on function public.fn_marca_1048_etiquetas_levadas() is %L',
                 'Marcador da migration 1048 (no chat, a etiqueta vai para o contato): sem efeito, ninguém chama. '
                 'O texto a seguir diz que a cópia única de conversations.tags para contacts.tags já rodou nesta '
                 'instalação; o baseline reaplicado pula a cópia enquanto ele estiver aqui. [copia_1048_feita]');

  raise notice '1048: % etiqueta(s) de conversa levada(s) a % contato(s)', v_etiquetas, v_contatos;
  if v_fora > 0 then
    raise notice '1048: % etiqueta(s) de % contato(s) ficaram só na conversa: o contato chegou ao teto de % etiquetas',
      v_fora, v_contatos_no_teto, c_teto;
  end if;
end
$hb_1048$;
