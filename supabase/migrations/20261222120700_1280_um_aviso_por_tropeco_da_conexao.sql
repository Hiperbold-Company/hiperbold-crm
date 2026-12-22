-- manifest: **As idas e voltas da conexão viram UM aviso na Central, com a contagem de quedas (oficial #6098, adaptado).** `channel_session_health` ganha o item da Central do tropeço, o começo, a última volta e as quedas. O aviso fecha na volta, como antes; cair de novo em até 10 minutos reabre o mesmo item. Diferença do oficial: guardamos a volta (`episode_ended_at`) e o item (`episode_item_id`) em vez de `episode_origin`, para o fechamento não depender da varredura; o e-mail de queda não muda. Só colunas novas, nulas ou zero; nenhum dado existente é alterado. Baseline idempotente.

alter table public.channel_session_health
  add column if not exists episode_item_id uuid,
  add column if not exists episode_started_at timestamptz,
  add column if not exists episode_ended_at timestamptz,
  add column if not exists episode_drops integer not null default 0;

comment on column public.channel_session_health.episode_item_id is
  'O item da Central (agent_inbox_items.id) deste tropeço. Sem chave estrangeira: item apagado faz a próxima queda abrir outro.';
comment on column public.channel_session_health.episode_started_at is
  'Quando a conexão caiu pela primeira vez neste tropeço.';
comment on column public.channel_session_health.episode_ended_at is
  'Quando ela voltou pela última vez. Cair de novo em até 10 minutos reabre o mesmo item; nulo = caída agora ou nunca avisou.';
comment on column public.channel_session_health.episode_drops is
  'Quedas contadas neste tropeço.';

notify pgrst, 'reload schema';
