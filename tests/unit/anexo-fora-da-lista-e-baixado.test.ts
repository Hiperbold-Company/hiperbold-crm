/**
 * Anexo que o navegador executaria (HTML, SVG, tipo desconhecido) sai do Storage
 * com `download`; o que a tela mostra (imagem, áudio, vídeo, PDF) segue abrindo.
 * Vale o tipo da linha E o do objeto guardado (oficial #6560).
 */
import { describe, expect, it, vi } from "vitest";

import { assinarParaONavegador } from "@/lib/messaging/media/assinar-para-o-navegador";

async function baixa(linha: string | null, objeto: string | null | Error) {
  const createSignedUrl = vi.fn().mockResolvedValue({ data: { signedUrl: "u" }, error: null });
  const info = vi.fn(async () => {
    if (objeto instanceof Error) throw objeto;
    return { data: { contentType: objeto }, error: null };
  });
  await assinarParaONavegador({ createSignedUrl, info } as never, "p/a", 60, linha);
  return createSignedUrl.mock.calls[0]![2]?.download === true;
}

describe("assinarParaONavegador", () => {
  it.each(["image/png", "audio/ogg; codecs=opus", "video/mp4", "application/pdf"])("abre %s na aba", async (m) => {
    expect(await baixa(m, m)).toBe(false);
  });

  it.each(["text/html", "image/svg+xml", "application/octet-stream", null])("baixa %s", async (m) => {
    expect(await baixa(m, m)).toBe(true);
  });

  it("linha diz imagem e o objeto é HTML: baixa", async () => {
    expect(await baixa("image/png", "text/html")).toBe(true);
  });

  it("não deu para conferir o objeto: baixa", async () => {
    expect(await baixa("image/png", new Error("rede"))).toBe(true);
    expect(await baixa("image/png", null)).toBe(true);
  });
});
