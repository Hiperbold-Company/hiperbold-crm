/**
 * O download de arquivo da API não pode tirar a pessoa da página: no erro,
 * `FalhaNoDownload` com a frase da rota; no sucesso, um `<a download>` com o
 * nome do `Content-Disposition`. O `fetch` é o do navegador (dublê aqui), e o
 * clique no link é observado no DOM de verdade (jsdom).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { baixarArquivo, FalhaNoDownload } from "./baixar-arquivo";

const cliques: Array<{ download: string; href: string }> = [];

beforeEach(() => {
  cliques.length = 0;
  vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (this: HTMLAnchorElement) {
    cliques.push({ download: this.download, href: this.href });
  });
  URL.createObjectURL = vi.fn(() => "blob:arquivo");
  URL.revokeObjectURL = vi.fn();
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("baixarArquivo", () => {
  it("sucesso: baixa com o nome do Content-Disposition e devolve os headers", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        new Response("BEGIN:VCARD\r\nEND:VCARD\r\n", {
          status: 200,
          headers: {
            "Content-Disposition": 'attachment; filename="contato-ana.vcf"',
            "X-Export-Truncado": "true",
          },
        }),
      ),
    );
    const r = await baixarArquivo("/api/v1/x", undefined, "padrao.vcf");
    expect(r.arquivo).toBe("contato-ana.vcf");
    expect(r.headers.get("X-Export-Truncado")).toBe("true");
    expect(cliques).toEqual([{ download: "contato-ana.vcf", href: "blob:arquivo" }]);
  });

  it("recusa: lança FalhaNoDownload com a frase da rota e não baixa nada", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        Response.json({ error: { code: "validation_failed", message: "Contato anonimizado." } }, { status: 422 }),
      ),
    );
    const erro = await baixarArquivo("/api/v1/x", undefined, "padrao.vcf").catch((e: unknown) => e);
    expect(erro).toBeInstanceOf(FalhaNoDownload);
    expect((erro as FalhaNoDownload).mensagemDoServidor).toBe("Contato anonimizado.");
    expect((erro as FalhaNoDownload).status).toBe(422);
    expect(cliques).toHaveLength(0);
  });

  it("resposta sem JSON (HTML de proxy) ou rede caída: FalhaNoDownload sem frase", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response("<html>504</html>", { status: 504 })));
    const html = await baixarArquivo("/api/v1/x", undefined, "p.vcf").catch((e: unknown) => e);
    expect((html as FalhaNoDownload).mensagemDoServidor).toBeNull();

    vi.stubGlobal("fetch", vi.fn(async () => Promise.reject(new TypeError("fetch failed"))));
    const rede = await baixarArquivo("/api/v1/x", undefined, "p.vcf").catch((e: unknown) => e);
    expect(rede).toBeInstanceOf(FalhaNoDownload);
    expect((rede as FalhaNoDownload).status).toBeNull();
    expect(cliques).toHaveLength(0);
  });
});
