# Evidência: bloco "Origem" no detalhe do negócio

Gerada por `tests/e2e/bloco-origem-do-negocio.spec.ts` (job `e2e` do CI), pela tela:
funil, clique no cartão, dossiê aberto, seção "Origem".

- `01-com-anuncio.png`: negócio nascido de mensagem com anúncio. Mostra o título e o texto do anúncio, a rede (Instagram), a mídia (Vídeo), o `ctwa_clid` e as UTMs do negócio; sem selo "Do contato" e sem miniatura (host recusado, nenhuma imagem externa é buscada).
- `02-sem-origem.png`: negócio sem origem em lugar nenhum. Mostra "Origem não registrada".
- `03-do-contato.png`: negócio sem origem própria, contato com anúncio de primeiro toque. Mostra o anúncio e o `ctwa_clid` do contato com o selo "Do contato".
