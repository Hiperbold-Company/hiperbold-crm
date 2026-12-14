import type { Page } from "@playwright/test";

import type { AbaDoContato } from "@/lib/inbox/abas-do-contato";

/**
 * Abre uma aba do painel do contato no computador. O painel abre em "Resumo" e
 * esconde os blocos das outras abas (oficial #5472); o mapa bloco → aba é
 * `LUGAR_DO_BLOCO`. Abrir a aba que já está aberta não muda nada.
 */
export async function abrirAbaDoPainel(page: Page, aba: AbaDoContato): Promise<void> {
  await page.locator(`[data-aba-botao="${aba}"]`).filter({ visible: true }).first().click();
}
