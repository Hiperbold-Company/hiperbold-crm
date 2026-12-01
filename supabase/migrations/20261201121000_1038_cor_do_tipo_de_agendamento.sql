-- manifest: **Cor do tipo de agendamento volta como PONTO (fork Hiperbold, 01/12/2026).** `calendar_event_types.color_slot smallint` (1..8, nulo = sem cor) apontando para a paleta fixa de etiquetas, com CHECK idempotente que limpa valores fora da faixa antes de criar a constraint. Espelho no apêndice do `supabase/baseline.sql`.
--
-- Decisão do dono do produto: a migration 0186 tirou `calendar_event_types.color` porque duas colorações
-- disputavam o mesmo pixel do compromisso. A cor da PESSOA segue sendo o fundo do bloco; a cor do TIPO volta
-- só como um ponto pequeno, mais a legenda da Agenda. Guarda posição na paleta, não hex livre.
alter table public.calendar_event_types
  add column if not exists color_slot smallint;

-- Auto-curativa: limpa o que a constraint recusaria ANTES de criá-la (o update.sh reaplica sem ON_ERROR_STOP).
update public.calendar_event_types
   set color_slot = null
 where color_slot is not null and color_slot not between 1 and 8;

alter table public.calendar_event_types
  drop constraint if exists calendar_event_types_color_slot_valido;
alter table public.calendar_event_types
  add constraint calendar_event_types_color_slot_valido
  check (color_slot is null or color_slot between 1 and 8);

comment on column public.calendar_event_types.color_slot is
  'A cor do tipo na Agenda, como POSICAO (1..8) na paleta fixa de lib/tags/cor-da-etiqueta.ts (PALETA_DE_ETIQUETAS). NULL = sem cor (sem ponto). Nao e hex: a tela decide o tom, e a pessoa continua sendo o fundo do compromisso.';

notify pgrst, 'reload schema';
