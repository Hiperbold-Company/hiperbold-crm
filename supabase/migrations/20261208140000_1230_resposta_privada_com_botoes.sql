-- manifest: resposta privada do Instagram com botões (modelo de botões da Meta, até 3, de resposta ou de link https): a fila guarda os botões e o rastro do envio (botoes_recusados quando a Meta recusa e sai só o texto)
--
-- ---- botões na resposta privada do Instagram (migration 1230) ----
-- botoes: até 3 botões do modelo de botões da Meta ({tipo, titulo[, url]}); nulo = só texto.
-- metadados: rastro do envio (botoes_enviados; ou botoes_recusados + código/mensagem da Meta
-- quando a fila reenviou só o texto). Nunca leva token.
alter table public.meta_social_fila_de_envio
  add column if not exists botoes jsonb
    constraint meta_social_fila_de_envio_botoes_check
    check (botoes is null or (jsonb_typeof(botoes) = 'array' and jsonb_array_length(botoes) between 1 and 3));
alter table public.meta_social_fila_de_envio
  add column if not exists metadados jsonb not null default '{}'::jsonb;

