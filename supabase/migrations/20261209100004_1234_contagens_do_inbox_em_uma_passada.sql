-- manifest: função `public.fn_inbox_contagens` — as seis contagens das abas do Inbox numa varredura só, security invoker (oficial #5856, forma do fork)
--
-- ─── O defeito ───────────────────────────────────────────────────────────────
-- `GET /api/v1/conversations/counts` fazia SEIS leituras da tabela
-- `conversations` por requisição (fila, automático, minhas, todas, fechadas,
-- arquivadas). "Todas", "Fechadas" e "Arquivadas" crescem com o histórico
-- inteiro, e a rota roda a cada 30 s em toda tela, para toda pessoa logada.
--
-- ─── O desenho ───────────────────────────────────────────────────────────────
-- Uma varredura só, com `count(*) filter (where …)` por aba. `comando_da_conversa`
-- é avaliada UMA vez por linha (antes, nas duas consultas que a pediam).
--
-- Forma do fork Hiperbold: o oficial devolve também "Pessoal", o mapa por fila
-- e o teto das pastas, que o fork não tem. Aqui a função espelha a rota do fork:
-- "Todas" sem corte de status, fechadas e arquivadas exatas, e o filtro
-- "Aguardando resposta" (migration 1027: `awaiting_reply` e não-grupo) em todas
-- as abas. O atendente escolhido vale em todas menos "Minhas".
--
-- ─── O que NÃO vem para o SQL ────────────────────────────────────────────────
-- As réguas ficam no TypeScript; a função recebe o resultado delas:
-- contatos pessoais e canais desativados como listas de id, o conjunto de
-- comandos da Fila e os status terminais como listas. O marcador (etiqueta)
-- fica de fora: com etiqueta escolhida a rota continua no caminho antigo.
--
-- ─── RLS ─────────────────────────────────────────────────────────────────────
-- `security invoker`: a varredura passa pela policy de SELECT de
-- `conversations` (fn_can_view_conversation), como a rota user-scoped. Um
-- `agent` em modo own* recebe o próprio escopo; duas organizações não se
-- misturam. `p_org` só ESTREITA o que a RLS já libera; nenhum parâmetro amplia.
create or replace function public.fn_inbox_contagens(
  p_org uuid,
  p_canal uuid default null,
  p_atendente uuid default null,
  p_aguardando boolean default false,
  p_so_nao_lidas boolean default false,
  p_usuario uuid default null,
  p_participadas uuid[] default '{}',
  p_comandos text[] default '{}',
  p_terminais text[] default '{closed,archived}',
  p_desativados uuid[] default '{}',
  p_pessoais uuid[] default '{}'
) returns jsonb
language sql
stable
security invoker
set search_path = public
as $$
with base as materialized (
  select
    c.status,
    (p_atendente is null or c.assigned_to_user_id = p_atendente) as do_atendente,
    ((p_usuario is not null and c.assigned_to_user_id = p_usuario)
      or c.id = any(p_participadas)) as minha,
    public.comando_da_conversa(c) as comando
  from public.conversations c
  where c.organization_id = p_org
    and (p_canal is null or c.channel_session_id = p_canal)
    and (not p_aguardando or (c.awaiting_reply is true and c.is_group is false))
    and (not p_so_nao_lidas or c.unread_count_for_assignee > 0)
    and not (c.channel_session_id = any(p_desativados))
    and not (c.contact_id = any(p_pessoais))
)
select jsonb_build_object(
  'fila', count(*) filter (where b.do_atendente and b.comando = any(p_comandos)),
  'automatico', count(*) filter (where b.do_atendente and b.comando = 'automatico'),
  'mine', count(*) filter (where b.minha and not (b.status = any(p_terminais))),
  'all', count(*) filter (where b.do_atendente),
  'closed', count(*) filter (where b.do_atendente and b.status = 'closed'),
  'archived', count(*) filter (where b.do_atendente and b.status = 'archived')
)
from base b;
$$;

comment on function public.fn_inbox_contagens(
  uuid, uuid, uuid, boolean, boolean, uuid, uuid[], text[], text[], uuid[], uuid[]
) is
  'As seis contagens das abas do Inbox numa varredura só (oficial #5856, forma do fork Hiperbold). SECURITY INVOKER de propósito: a RLS de conversations continua valendo. As réguas (pessoal, canais desativados, comandos da Fila, terminais) continuam no TypeScript; a função recebe o resultado delas. Não é usada quando há etiqueta escolhida.';

revoke execute on function public.fn_inbox_contagens(
  uuid, uuid, uuid, boolean, boolean, uuid, uuid[], text[], text[], uuid[], uuid[]
) from public, anon;
grant execute on function public.fn_inbox_contagens(
  uuid, uuid, uuid, boolean, boolean, uuid, uuid[], text[], text[], uuid[], uuid[]
) to authenticated, service_role;

-- O PostgREST guarda o schema em cache: sem este aviso a função nova pode
-- responder "não encontrada" até o próximo reload, e a rota cai no caminho das
-- seis consultas. Repetir é inofensivo.
notify pgrst, 'reload schema';
