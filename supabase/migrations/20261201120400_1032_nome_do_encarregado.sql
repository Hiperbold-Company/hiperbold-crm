-- manifest: **Nome do encarregado (DPO) ao lado do e-mail (fork Hiperbold, 01/12/2026).** `organizations.dpo_name` (text, nulável): o nome de quem responde pelos dados, mostrado como "Nome <e-mail>" no PDF de LGPD, nas páginas públicas e em Configurações. Sem nome, o e-mail aparece sozinho, como antes. Espelho no apêndice do `supabase/baseline.sql`.
--
-- Mesma tabela e mesmo dono de `dpo_email`: quem edita é o admin da organização, pela mesma tela e pelo mesmo
-- caminho (`atualizarDadosDaEmpresa`), que audita o nome do campo em `org.updated`. Sem RLS nova: a coluna herda
-- as policies da tabela. Idempotente.

alter table public.organizations add column if not exists dpo_name text;
