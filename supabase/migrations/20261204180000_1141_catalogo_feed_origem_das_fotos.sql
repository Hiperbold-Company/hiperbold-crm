-- manifest: Catálogo por feed — `catalog_products.fotos_origem` (text[], nulo) guarda as URLs do feed de onde vieram as fotos, na ordem de `fotos`; a sincronização passa a comparar o feed com ela (e não com o caminho no bucket), então a foto que não mudou não é baixada de novo a cada rodada, e só a troca de verdade apaga os arquivos antigos. Idempotente; reaplica o grant por coluna do custo (1068) para a coluna chegar a `authenticated`.
--
-- 1141 — Origem das fotos do feed (fork Hiperbold, Fase 17, achado ALTA 1 da auditoria de 03/12).
--
-- `fotos` guarda CAMINHOS no bucket (`<org>/<produto>/<uuid>.<ext>`, migration 0390); o feed traz
-- URLs. Comparar uma com a outra dava "mudou" em toda rodada: cada foto era baixada de novo a cada
-- 2 horas e os arquivos antigos ficavam no bucket. A coluna nova é a memória de onde cada caminho
-- veio. NULO = as fotos não vieram do feed (tela, planilha, cadastro por URL) ou vieram antes desta
-- migration — a próxima rodada baixa uma vez e preenche.
--
-- No núcleo, e não na provisionadora do módulo: a ADR-0002 reprova provisionadora que altera
-- tabela do núcleo, e coluna nula não pesa para quem não usa o feed.
-- Sem BEGIN/COMMIT (o runner já envolve em transação).

alter table public.catalog_products
  add column if not exists fotos_origem text[];

comment on column public.catalog_products.fotos_origem is
  'URLs do feed de onde vieram as fotos, na mesma ordem de `fotos` (catálogo por feed, migration 1141). A sincronização compara o feed com esta coluna, não com os caminhos do bucket. Nulo = fotos que não vieram do feed.';

-- A coluna nova só chega a `authenticated` (grant por coluna desde a 1068: o custo fica de fora)
-- recalculando a lista de colunas: a rota do feed grava `fotos_origem` pela sessão do gerente.
select public.fn_catalogo_custo_so_para_gerente();

notify pgrst, 'reload schema';
