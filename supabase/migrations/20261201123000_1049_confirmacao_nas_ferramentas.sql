-- manifest: **Confirmação nas ferramentas da IA (fork Hiperbold, Leva 4).** A organização marca quais ferramentas de ESCRITA do catálogo pedem confirmação humana (`ai_tools_confirmacao`, organização + nome da ferramenta, quem marcou e quando). Quando o agente chama uma ferramenta marcada, a ponte (`lib/ai/runtime/tools.ts`) não executa: grava a chamada já validada em `ai_tool_confirmations` (status pending) e devolve ao modelo "aguardando aprovação". Em IA › Sugestões a equipe aprova (a ferramenta roda no servidor pela MESMA ponte, com os argumentos gravados) ou recusa (com motivo opcional); as duas decisões são auditadas. Uma pendente por organização + ferramenta + argumentos + contato. Anonimizar o contato apaga as chamadas dele (os argumentos podem citar a pessoa). RLS de leitura por membro, mais a restritiva `visibilidade_por_atendente` (visibility_mode pela conversa) nesta tabela e em `ai_tag_suggestions` (1046); escrita só do service role. Espelho no apêndice do `supabase/baseline.sql`.
-- Cria função: entra ANTES da VARREDURA anon.

-- (1) Quais ferramentas pedem confirmação. Tabela, e não chave em `organizations.settings`: mesmo
-- molde da 1043 (`ai_skills_desligadas`) — marcar e desmarcar são um insert/delete por nome, sem
-- disputar a linha da organização com as outras escritas de `settings`.
create table if not exists public.ai_tools_confirmacao (
  organization_id uuid not null references public.organizations(id) on delete cascade,
  tool_name text not null,
  marcada_por uuid references auth.users(id) on delete set null,
  marcada_em timestamptz not null default now(),
  primary key (organization_id, tool_name),
  constraint ai_tools_confirmacao_nome_tamanho check (char_length(tool_name) between 1 and 120)
);

alter table public.ai_tools_confirmacao enable row level security;

revoke all on public.ai_tools_confirmacao from public, anon, authenticated, service_role;
grant select on public.ai_tools_confirmacao to authenticated;
grant select, insert, delete on public.ai_tools_confirmacao to service_role;

drop policy if exists tenant_isolation_ai_tools_confirmacao_all on public.ai_tools_confirmacao;
create policy tenant_isolation_ai_tools_confirmacao_all on public.ai_tools_confirmacao for select
  to authenticated
  using (organization_id in (select public.fn_user_org_ids()));

comment on table public.ai_tools_confirmacao is
  'Migration 1049 (fork Hiperbold): ferramentas de escrita do catálogo que pedem confirmação humana nesta organização. Linha presente = a chamada do agente vira pendente em ai_tool_confirmations em vez de executar. Escrita pela rota PUT /api/v1/ai/confirmacao-de-ferramentas/[name] (manager, auditada).';

-- (2) As chamadas que esperam a equipe. O contato é o do TURNO (quem a conversa atende): é o
-- escopo com que a ferramenta roda na aprovação, e é por ele que a anonimização alcança a linha.
create table if not exists public.ai_tool_confirmations (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  tool_name text not null,
  -- Os argumentos como a ponte os validou (Zod da ferramenta), depois da higiene e da tradução
  -- do negócio do turno. É exatamente o que roda na aprovação.
  args jsonb not null default '{}'::jsonb,
  -- sha256 do JSON canônico dos argumentos: a "revisão" que a tela mostra e devolve ao aprovar.
  args_hash text not null,
  contact_id uuid references public.contacts(id) on delete cascade,
  conversation_id uuid references public.conversations(id) on delete cascade,
  proposed_by_agent_id uuid references public.ai_agents(id) on delete set null,
  status text not null default 'pending',
  proposed_at timestamptz not null default now(),
  decided_at timestamptz,
  decided_by_user_id uuid references auth.users(id) on delete set null,
  -- Por que a equipe recusou: o laço de retorno (onde a IA erra ao agir).
  motivo_recusa text,
  -- Só o desfecho em código ('ok', 'ferramenta_fora_do_agente'...), nunca o retorno cru da ferramenta.
  resultado_codigo text,
  constraint ai_tool_confirmations_nome_tamanho check (char_length(tool_name) between 1 and 120),
  constraint ai_tool_confirmations_hash_forma check (args_hash ~ '^[0-9a-f]{64}$'),
  constraint ai_tool_confirmations_args_objeto check (jsonb_typeof(args) = 'object'),
  constraint ai_tool_confirmations_status_check check (status in ('pending', 'approved', 'dismissed', 'failed')),
  constraint ai_tool_confirmations_motivo_tamanho check (motivo_recusa is null or char_length(motivo_recusa) <= 300),
  constraint ai_tool_confirmations_resultado_tamanho check (resultado_codigo is null or char_length(resultado_codigo) <= 120),
  constraint ai_tool_confirmations_decisao_coerente check ((status = 'pending') = (decided_at is null))
);

-- A mesma chamada repetida (no turno ou no seguinte) não duplica a pendente.
create unique index if not exists ai_tool_confirmations_pendente_unica
  on public.ai_tool_confirmations (
    organization_id, tool_name, args_hash,
    coalesce(contact_id, '00000000-0000-0000-0000-000000000000'::uuid)
  )
  where status = 'pending';
create index if not exists idx_ai_tool_confirmations_org_status
  on public.ai_tool_confirmations (organization_id, status, proposed_at desc);
create index if not exists idx_ai_tool_confirmations_contato
  on public.ai_tool_confirmations (contact_id) where contact_id is not null;
create index if not exists idx_ai_tool_confirmations_conversa
  on public.ai_tool_confirmations (conversation_id) where conversation_id is not null;

alter table public.ai_tool_confirmations enable row level security;

-- A equipe LÊ pela sessão (RLS por organização). Quem escreve é o servidor (service role): a
-- ponte ao gravar a pendente e a rota de decisão, que revalida papel e organização antes.
drop policy if exists tenant_isolation_ai_tool_confirmations_select on public.ai_tool_confirmations;
create policy tenant_isolation_ai_tool_confirmations_select on public.ai_tool_confirmations
  for select to authenticated
  using (organization_id in (select public.fn_user_org_ids()));

revoke all on public.ai_tool_confirmations from public, anon, authenticated, service_role;
grant select on public.ai_tool_confirmations to authenticated;
grant select, insert, update, delete on public.ai_tool_confirmations to service_role;

comment on table public.ai_tool_confirmations is
  'Migration 1049 (fork Hiperbold): chamada de ferramenta do agente de IA marcada "pede confirmação" (ai_tools_confirmacao). A equipe aprova (a ferramenta roda com os argumentos gravados) ou recusa em IA › Sugestões; os dois são auditados. A trava da aprovação é o update condicionado a status = pending e à revisão (args_hash) que a tela viu.';

-- (3) LGPD: anonimizar o contato apaga as chamadas dele e as das conversas dele. Os argumentos
-- são texto que o modelo escreveu sobre a pessoa (título de tarefa, valor de campo).
-- Mesmo padrão da 1046 (fn_apaga_sugestoes_de_etiqueta_de_contato_anonimizado).
create or replace function public.fn_apaga_confirmacoes_de_ferramenta_de_contato_anonimizado()
  returns trigger
  language plpgsql
  security definer
  set search_path to pg_temp
as $$
begin
  delete from public.ai_tool_confirmations s
   where s.organization_id = new.organization_id
     and (
       s.contact_id = new.id
       or s.conversation_id in (select c.id from public.conversations c
                                 where c.organization_id = new.organization_id and c.contact_id = new.id)
     );
  return new;
end$$;

revoke execute on function public.fn_apaga_confirmacoes_de_ferramenta_de_contato_anonimizado() from public, anon, authenticated;

drop trigger if exists trg_contacts_anonimizado_apaga_confirmacoes_de_ferramenta on public.contacts;
create trigger trg_contacts_anonimizado_apaga_confirmacoes_de_ferramenta
  after update of is_anonymized on public.contacts
  for each row
  when (new.is_anonymized = true and coalesce(old.is_anonymized, false) = false)
  execute function public.fn_apaga_confirmacoes_de_ferramenta_de_contato_anonimizado();

-- (4) Visibilidade por atendente nas DUAS filas de sugestão da IA (esta e a das etiquetas, 1046).
-- A policy de tenant isola a organização, não a conversa: sem isto, o agent em `own` ou
-- `own_and_unassigned` lia pela REST a chamada (e os argumentos, que citam a pessoa) de conversa
-- de outro atendente. Mesmo molde das 16 filhas (0939 + atalho da 0976): restritiva de SELECT,
-- o atalho `fn_orgs_com_visao_total()` primeiro (uma vez por consulta) e a regra única
-- `fn_registro_filho_visivel` por linha só para quem não tem visão total. Linha sem conversa (nem
-- negócio, nas etiquetas) segue da organização, como nas outras filhas. Reaplicável:
-- drop policy if exists + create, um DO por tabela com lock_timeout curto.
do $t_ai_tool_confirmations_visibilidade$
begin
 perform set_config('lock_timeout','3s',true);
 drop policy if exists visibilidade_por_atendente on public.ai_tool_confirmations;
 create policy visibilidade_por_atendente on public.ai_tool_confirmations as restrictive for select using ((organization_id in (select public.fn_orgs_com_visao_total()) or public.fn_registro_filho_visivel(organization_id, conversation_id, null)));
end
$t_ai_tool_confirmations_visibilidade$;

do $t_ai_tag_suggestions_visibilidade$
begin
 perform set_config('lock_timeout','3s',true);
 drop policy if exists visibilidade_por_atendente on public.ai_tag_suggestions;
 create policy visibilidade_por_atendente on public.ai_tag_suggestions as restrictive for select using ((organization_id in (select public.fn_orgs_com_visao_total()) or public.fn_registro_filho_visivel(organization_id, conversation_id, lead_id)));
end
$t_ai_tag_suggestions_visibilidade$;

notify pgrst, 'reload schema';
