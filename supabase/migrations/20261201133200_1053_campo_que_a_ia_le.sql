-- manifest: **"A IA pode ler este campo" na definição do campo personalizado da organização (trazido do oficial, adaptado).** Coluna `custom_field_definitions.ia_pode_ler boolean not null default true`: o que já existia e o que a adoção do legado cria nascem marcados (nada muda para quem já usa); o app grava `false` em campo novo. Reaplicar não remarca o que o dono desmarcou (`add column if not exists`). Campo restrito nunca chega à IA, marcado ou não; a projeção em `settings.fields` não muda. Espelho no apêndice do `supabase/baseline.sql`; prova em `tests/invariants/campo-que-a-ia-le.test.ts`.
-- 1053 — "A IA PODE LER ESTE CAMPO" NA DEFINIÇÃO DO CAMPO DA ORGANIZAÇÃO (trazido do oficial).
--
-- No repositório oficial a marca mora em cada campo do funil e a AUSÊNCIA é desmarcado: ao
-- atualizar, todo campo antigo deixou de ir ao modelo até alguém marcá-lo à mão. Aqui o campo é da
-- organização (1015) e a decisão do dono é não exigir ação de quem já usa:
--  - o DEFAULT DA COLUNA É `true`, e fica `true`. Ao ser criada, a coluna nasce marcada em toda
--    definição que já existe; a adoção do legado (`fn_adotar_campos_legados_da_organizacao`, que
--    insere sem nomear a coluna) também cria marcada — os campos que a IA lia continuam lidos;
--  - campo NOVO nasce DESMARCADO pelo app: o único insert (`criarDefinicao`, em
--    `lib/campos/administracao.ts`) grava `ia_pode_ler = false` explícito;
--  - reaplicar (o `update.sh` re-aplica o baseline inteiro) não remarca nada: `add column if not
--    exists` não toca linha nenhuma quando a coluna já existe. O guarda do backfill é a própria
--    existência da coluna — não há marcador à parte que possa se perder.
--
-- Campo restrito (`publico = false`) nunca chega à IA, marcado ou não: a marca só SOMA ao corte
-- (`chavesForaDaIaDaOrganizacao`, em `lib/campos/chaves-restritas.ts`). A projeção em
-- `crm_pipelines.settings.fields` não muda: quem lê a marca é a leitura da IA, direto da tabela.
--
-- Sem função nova, sem BEGIN/COMMIT, portável em psql puro.

alter table public.custom_field_definitions
  add column if not exists ia_pode_ler boolean not null default true;

comment on column public.custom_field_definitions.ia_pode_ler is
  'Migration 1053: "A IA pode ler este campo". true = o valor chega ao agente de IA; false = fica só nas telas. Default true para o que já existia e para a adoção do legado; o app cria campo novo com false. Campo com publico = false nunca chega à IA, marcado ou não.';
