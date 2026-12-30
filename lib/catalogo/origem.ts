/**
 * As origens que uma SINCRONIZAÇÃO escreve em `catalog_products.origem` (vocabulário aberto, sem
 * CHECK). Cada rodada só enxerga os produtos da própria origem: sem isso, o feed da revenda
 * desativaria o que veio do WhatsApp por "ter saído do feed", e o contrário.
 */
export const ORIGEM_DO_FEED = "feed";
export const ORIGEM_DO_WHATSAPP = "whatsapp";
export type OrigemSincronizada = typeof ORIGEM_DO_FEED | typeof ORIGEM_DO_WHATSAPP;
