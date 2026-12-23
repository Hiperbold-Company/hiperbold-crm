/**
 * O handler lê a chave do consumidor no topo do módulo. Se o worker chegar ao registro de handlers
 * pelos próprios imports, quem carrega o worker primeiro quebra na partida ("Cannot access
 * 'MEDIA_DERIVE_CONSUMER_KEY' before initialization"). Aqui o worker é o primeiro a carregar.
 */
import { expect, it } from "vitest";

it("carregar o worker antes do registro não derruba o handler", async () => {
  const worker = await import("@/workers/media-derive-worker");
  const { mediaDeriveHandler } = await import("@/workers/media-derive-worker.handler");
  expect(mediaDeriveHandler.key).toBe(worker.MEDIA_DERIVE_CONSUMER_KEY);
}, 60_000);
