-- manifest: **Chave liga/desliga das Ações da IA (fork Hiperbold, Leva 3).** Tabela `ai_skills_desligadas` (organização + nome da skill, quem desligou e quando): a linha presente tira a skill de TODOS os agentes da organização — `loadSkills` filtra por nome, então nem a cópia da organização nem a versão de plataforma do mesmo nome entram no turno — sem desinstalar e sem apagar versão nem ponteiro. Apagar a linha liga de novo. RLS de leitura por membro; escrita só do service role (rota com papel manager e auditoria). Espelho no apêndice do `supabase/baseline.sql`.
--
-- Por que tabela e não coluna em `skill_pointers`: skill de catálogo que a organização nunca
-- instalou NÃO tem ponteiro da organização e mesmo assim roda (fallback de plataforma em
-- `loadSkills`). Uma coluna no ponteiro não alcançaria essas; a chave por nome alcança todas.
-- Idempotente.

create table if not exists public.ai_skills_desligadas (
  organization_id uuid not null references public.organizations(id) on delete cascade,
  skill_name text not null,
  desligada_por uuid references auth.users(id) on delete set null,
  desligada_em timestamptz not null default now(),
  primary key (organization_id, skill_name),
  constraint ai_skills_desligadas_nome_tamanho check (char_length(skill_name) between 1 and 120)
);

alter table public.ai_skills_desligadas enable row level security;

revoke all on public.ai_skills_desligadas from public, anon, authenticated;
grant select on public.ai_skills_desligadas to authenticated;
grant select, insert, delete on public.ai_skills_desligadas to service_role;

drop policy if exists tenant_isolation_ai_skills_desligadas_all on public.ai_skills_desligadas;
create policy tenant_isolation_ai_skills_desligadas_all on public.ai_skills_desligadas for select
  using (organization_id in (select * from public.fn_user_org_ids()));

comment on table public.ai_skills_desligadas is
  'Migration 1043 (fork Hiperbold): Ações da IA (skills) desligadas por organização. Linha presente = a skill de mesmo nome (da organização ou de plataforma) não entra no turno de nenhum agente da organização (lib/agent-engine/agent/skills.ts, loadSkills). Escrita pela rota PUT /api/v1/ai/skills/[name]/ligada (manager, auditada).';
