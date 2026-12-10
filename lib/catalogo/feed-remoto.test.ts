import { describe, expect, it, vi } from "vitest";

import { buscarFeedDaUrl } from "@/lib/catalogo/feed-remoto";
import type { RedeDoFeed } from "@/lib/catalogo/rede-do-feed";

/**
 * A BUSCA DO FEED passa pela guarda de saída do webhook (https sempre, host literal e o IP
 * RESOLVIDO) ANTES de cada requisição — inclusive a de cada salto de redirecionamento — e a conexão
 * abre nos endereços que a guarda validou. A resolução do nome e a rede são trocadas pela injeção
 * (`rede`), como em `criarFetchSeguro`: o que se mede aqui é a ORDEM e o endereço usado.
 */

const PUBLICO = "203.0.113.10";

function rede(respostas: Array<() => Response>): RedeDoFeed & {
  buscar: ReturnType<typeof vi.fn>;
  resolverHost: ReturnType<typeof vi.fn>;
} {
  let i = 0;
  return {
    resolverHost: vi.fn(async (host: string) => {
      if (host === "interno.example") throw new Error("unsafe_url:private_ip");
      return [PUBLICO];
    }),
    buscar: vi.fn(async () => {
      const r = respostas[Math.min(i, respostas.length - 1)]!;
      i += 1;
      return r();
    }),
  };
}

describe("buscarFeedDaUrl — a guarda de saída", () => {
  it("endereço de metadados da nuvem é recusado sem nenhuma requisição", async () => {
    const r0 = rede([() => new Response("[]")]);
    const r = await buscarFeedDaUrl("https://169.254.169.254/latest/meta-data/", { rede: r0 });
    expect(r.ok).toBe(false);
    expect(r0.buscar).not.toHaveBeenCalled();
  });

  it("http é recusado sempre (https obrigatório, como no webhook de saída)", async () => {
    const r0 = rede([() => new Response("[]")]);
    const r = await buscarFeedDaUrl("http://revenda.example/feed.json", { rede: r0 });
    expect(r.ok).toBe(false);
    expect(r0.buscar).not.toHaveBeenCalled();
  });

  it("hostname público que resolve para dentro é recusado sem requisição", async () => {
    const r0 = rede([() => new Response("[]")]);
    const r = await buscarFeedDaUrl("https://interno.example/feed.json", { rede: r0 });
    expect(r.ok).toBe(false);
    expect(r0.buscar).not.toHaveBeenCalled();
  });

  it("redirecionamento para endereço interno é recusado ANTES do segundo salto", async () => {
    const r0 = rede([() => new Response(null, { status: 302, headers: { location: "https://interno.example/x" } })]);
    const r = await buscarFeedDaUrl("https://revenda.example/feed.json", { rede: r0 });
    expect(r.ok).toBe(false);
    expect(r0.buscar).toHaveBeenCalledTimes(1);
    expect(r0.resolverHost).toHaveBeenLastCalledWith("interno.example");
  });

  it("Location torto devolve recusa, não exceção", async () => {
    const r0 = rede([() => new Response(null, { status: 302, headers: { location: "http://[::1" } })]);
    const r = await buscarFeedDaUrl("https://revenda.example/feed.json", { rede: r0 });
    expect(r).toEqual({ ok: false, motivo: "a origem redirecionou para um endereço inválido" });
  });

  it("a conexão abre no IP que a guarda validou", async () => {
    const r0 = rede([() => new Response('[{"id":"SKU-1"}]', { status: 200 })]);
    await buscarFeedDaUrl("https://revenda.example/feed.json", { rede: r0 });
    expect(r0.buscar).toHaveBeenCalledWith("https://revenda.example/feed.json", expect.anything(), [PUBLICO]);
  });

  it("o sinal de quem chama (orçamento da rodada) interrompe a busca", async () => {
    const r0: RedeDoFeed = {
      resolverHost: async () => [PUBLICO],
      buscar: (_url, init) =>
        new Promise<Response>((_, rejeitar) => {
          if (init.signal?.aborted) return rejeitar(new Error("aborted"));
          init.signal?.addEventListener("abort", () => rejeitar(new Error("aborted")));
        }),
    };
    const controle = new AbortController();
    const pendente = buscarFeedDaUrl("https://revenda.example/feed.json", { rede: r0, sinal: controle.signal });
    controle.abort();
    const r = await pendente;
    expect(r.ok).toBe(false);
  });

  it("controle: feed público e pequeno é lido", async () => {
    const r0 = rede([() => new Response('[{"id":"SKU-1"}]', { status: 200 })]);
    const r = await buscarFeedDaUrl("https://revenda.example/feed.json", { rede: r0 });
    expect(r).toEqual({ ok: true, texto: '[{"id":"SKU-1"}]' });
  });

  it("feed XML (Google Merchant / Yampi) é aceito, mas página HTML continua recusada", async () => {
    const xml = '<?xml version="1.0"?><rss><channel><item><g:id>1</g:id></item></channel></rss>';
    vi.stubGlobal("fetch", vi.fn(async () => new Response(xml, { status: 200 })));

    const okXml = await buscarFeedDaUrl("https://revenda.example/merchant.xml");
    expect(okXml).toEqual({ ok: true, texto: xml });

    vi.stubGlobal("fetch", vi.fn(async () => new Response("<!DOCTYPE html><html><body>500</body></html>", { status: 200 })));

    const erroHtml = await buscarFeedDaUrl("https://revenda.example/merchant.xml");
    expect(erroHtml).toEqual({ ok: false, motivo: "a origem respondeu uma página HTML, não um feed" });
  });
});
