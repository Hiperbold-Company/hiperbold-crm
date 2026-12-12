/**
 * O export do conjunto filtrado avisa a tela quando o teto cortou o arquivo
 * (`X-Export-Truncado`), e a recusa da rota chega como `FalhaNoDownload` com a
 * frase dela. O `fetch` é dublê (é o do navegador); o download é observado no
 * DOM de verdade.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { FalhaNoDownload } from "@/lib/http/baixar-arquivo";

import { baixarArquivoDoFiltro } from "./baixar-csv";

const urls: string[] = [];

function respostaDoExport(headers: Record<string, string>) {
  return vi.fn(async (url: string) => {
    urls.push(url);
    return new Response("nome,telefone\n", { status: 200, headers });
  });
}

beforeEach(() => {
  urls.length = 0;
  vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
  URL.createObjectURL = vi.fn(() => "blob:x");
  URL.revokeObjectURL = vi.fn();
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("baixarArquivoDoFiltro", () => {
  it("com X-Export-Truncado, devolve truncado e o nome -parcial", async () => {
    vi.stubGlobal(
      "fetch",
      respostaDoExport({
        "Content-Disposition": 'attachment; filename="contatos-2026-12-09-parcial.csv"',
        "X-Export-Truncado": "true",
      }),
    );
    const r = await baixarArquivoDoFiltro("formato=csv&search=ana", "contatos.csv");
    expect(r).toEqual({ arquivo: "contatos-2026-12-09-parcial.csv", truncado: true });
    expect(urls).toEqual(["/api/v1/contacts/export?formato=csv&search=ana"]);
  });

  it("sem o header, não é truncado", async () => {
    vi.stubGlobal(
      "fetch",
      respostaDoExport({ "Content-Disposition": 'attachment; filename="contatos-2026-12-09.vcf"' }),
    );
    expect((await baixarArquivoDoFiltro("formato=vcf", "contatos.vcf")).truncado).toBe(false);
  });

  it("recusa da rota vira FalhaNoDownload com a frase dela", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => Response.json({ error: { code: "rate_limited", message: "Muitas exportações." } }, { status: 429 })),
    );
    const erro = await baixarArquivoDoFiltro("formato=csv", "contatos.csv").catch((e: unknown) => e);
    expect(erro).toBeInstanceOf(FalhaNoDownload);
    expect((erro as FalhaNoDownload).mensagemDoServidor).toBe("Muitas exportações.");
  });
});
