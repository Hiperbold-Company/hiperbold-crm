import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { fetchWahaMedia } from "@/lib/messaging/media/waha-source";
import { MediaTooLargeError } from "@/lib/messaging/media/types";

const dns = vi.hoisted(() => ({ nomes: {} as Record<string, string> }));
vi.mock("node:dns/promises", () => {
  const lookup = async (host: string) => [{ address: dns.nomes[host] ?? "93.184.216.34", family: 4 }];
  return { lookup, default: { lookup } };
});

const WAHA_BASE = "http://localhost:3030";

describe("fetchWahaMedia", () => {
  beforeEach(() => {
    vi.stubEnv("WAHA_API_BASE_URL", WAHA_BASE);
    vi.stubEnv("WAHA_API_KEY", "hash123");
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it("baixa a mídia com X-Api-Key e retorna buffer + mime", async () => {
    const bytes = new Uint8Array([1, 2, 3]).buffer;
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(bytes, { status: 200, headers: { "content-type": "image/jpeg" } }),
    );
    vi.stubGlobal("fetch", fetchMock);

    const media = await fetchWahaMedia(`${WAHA_BASE}/api/files/abc.jpg`);
    expect(media.mime).toBe("image/jpeg");
    expect(media.buffer.byteLength).toBe(3);
    expect(fetchMock).toHaveBeenCalledWith(
      `${WAHA_BASE}/api/files/abc.jpg`,
      expect.objectContaining({ headers: { "X-Api-Key": "hash123" } }),
    );
  });

  it("reescreve host arbitrário p/ a base do WAHA (anti-SSRF por construção)", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValue(
        new Response(new ArrayBuffer(2), { status: 200, headers: { "content-type": "image/jpeg" } }),
      );
    vi.stubGlobal("fetch", fetchMock);

    await fetchWahaMedia("http://evil.example.com/api/files/x.jpg?q=1");
    expect(fetchMock).toHaveBeenCalledWith(
      `${WAHA_BASE}/api/files/x.jpg?q=1`,
      expect.anything(),
    );
  });

  it("reescreve a porta interna anunciada pelo WAHA p/ a base real", async () => {
    // WAHA anuncia localhost:3000 (porta interna do container); no host é 3030.
    const fetchMock = vi
      .fn()
      .mockResolvedValue(
        new Response(new ArrayBuffer(2), { status: 200, headers: { "content-type": "image/webp" } }),
      );
    vi.stubGlobal("fetch", fetchMock);

    await fetchWahaMedia("http://localhost:3000/api/files/sessao/sticker.webp");
    expect(fetchMock).toHaveBeenCalledWith(
      `${WAHA_BASE}/api/files/sessao/sticker.webp`,
      expect.anything(),
    );
  });

  it("propaga status HTTP de erro", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(null, { status: 404 })));
    await expect(fetchWahaMedia(`${WAHA_BASE}/api/files/gone.jpg`)).rejects.toThrow(
      "waha_media_404",
    );
  });

  it("rejeita mídia acima de 50MB", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        new Response(new ArrayBuffer(8), {
          status: 200,
          headers: { "content-type": "video/mp4", "content-length": String(60 * 1024 * 1024) },
        }),
      ),
    );
    await expect(fetchWahaMedia(`${WAHA_BASE}/api/files/big.mp4`)).rejects.toThrow(
      MediaTooLargeError,
    );
  });

  it("usa hintMime quando o content-type vem vazio", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(new Response(new ArrayBuffer(2), { status: 200 })),
    );
    const media = await fetchWahaMedia(`${WAHA_BASE}/api/files/x`, "audio/ogg; codecs=opus");
    expect(media.mime).toBe("audio/ogg; codecs=opus");
  });

  it("fluxo sem fim e sem content-length: para no teto em vez de encher a memória", async () => {
    let lidos = 0;
    const infinito = new ReadableStream<Uint8Array>({
      pull(controller) {
        lidos += 1;
        if (lidos > 200) controller.error(new Error("leu além do teto"));
        else controller.enqueue(new Uint8Array(1_048_576));
      },
    });
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(infinito)));
    await expect(fetchWahaMedia(`${WAHA_BASE}/api/files/x`)).rejects.toThrow(MediaTooLargeError);
    expect(lidos).toBeLessThan(80);
  });

  describe("redirecionamento", () => {
    const desvio = (location: string) => new Response(null, { status: 302, headers: { location } });
    const arquivo = () => new Response(new Uint8Array([1]), { headers: { "content-type": "image/jpeg" } });
    const chamadas = (spy: ReturnType<typeof vi.fn>) =>
      spy.mock.calls.map(([url, init]) => [url, (init as RequestInit).headers]);

    it("no próprio WAHA, em rede interna, segue com a chave", async () => {
      const spy = vi.fn().mockResolvedValueOnce(desvio("/api/files/y.jpg")).mockResolvedValueOnce(arquivo());
      vi.stubGlobal("fetch", spy);
      await fetchWahaMedia(`${WAHA_BASE}/api/files/x.jpg`);
      expect(chamadas(spy)[1]).toEqual([`${WAHA_BASE}/api/files/y.jpg`, { "X-Api-Key": "hash123" }]);
    });

    it("http para https no mesmo endereço segue com a chave, mesmo em rede interna", async () => {
      vi.stubEnv("WAHA_API_BASE_URL", "http://waha.interno");
      dns.nomes = { "waha.interno": "10.0.0.7" };
      const spy = vi.fn().mockResolvedValueOnce(desvio("https://waha.interno/api/files/x.jpg")).mockResolvedValueOnce(arquivo());
      vi.stubGlobal("fetch", spy);
      await fetchWahaMedia("http://waha.interno/api/files/x.jpg");
      expect(chamadas(spy)[1]).toEqual(["https://waha.interno/api/files/x.jpg", { "X-Api-Key": "hash123" }]);
    });

    it("para outro servidor público segue SEM a chave", async () => {
      const spy = vi.fn().mockResolvedValueOnce(desvio("https://cdn.exemplo.com/x.jpg")).mockResolvedValueOnce(arquivo());
      vi.stubGlobal("fetch", spy);
      await fetchWahaMedia(`${WAHA_BASE}/api/files/x.jpg`);
      expect(chamadas(spy)[1]).toEqual(["https://cdn.exemplo.com/x.jpg", {}]);
    });

    it.each(["http://169.254.169.254/latest", "http://localhost:6379/", "https://rebinding.exemplo/x"])(
      "para %s é recusado antes da requisição",
      async (destino) => {
        dns.nomes = { "rebinding.exemplo": "172.18.0.4" };
        const spy = vi.fn().mockResolvedValueOnce(desvio(destino)).mockResolvedValueOnce(arquivo());
        vi.stubGlobal("fetch", spy);
        await expect(fetchWahaMedia(`${WAHA_BASE}/api/files/x.jpg`)).rejects.toThrow(/unsafe_url:/);
        expect(spy).toHaveBeenCalledTimes(1);
      },
    );

    it("depois de sair, voltar ao endereço do WAHA não devolve a chave", async () => {
      vi.stubEnv("WAHA_API_BASE_URL", "https://waha.exemplo.com");
      const spy = vi
        .fn()
        .mockResolvedValueOnce(desvio("https://cdn.exemplo.com/x.jpg"))
        .mockResolvedValueOnce(desvio("https://waha.exemplo.com/api/files/x.jpg"))
        .mockResolvedValueOnce(arquivo());
      vi.stubGlobal("fetch", spy);
      await fetchWahaMedia("https://waha.exemplo.com/api/files/x.jpg");
      expect(chamadas(spy).map(([, headers]) => headers)).toEqual([{ "X-Api-Key": "hash123" }, {}, {}]);
    });

    it("depois de sair, voltar ao WAHA da rede interna é recusado", async () => {
      const spy = vi
        .fn()
        .mockResolvedValueOnce(desvio("https://cdn.exemplo.com/x.jpg"))
        .mockResolvedValueOnce(desvio(`${WAHA_BASE}/api/sessions`))
        .mockResolvedValueOnce(arquivo());
      vi.stubGlobal("fetch", spy);
      await expect(fetchWahaMedia(`${WAHA_BASE}/api/files/x.jpg`)).rejects.toThrow(/unsafe_url:/);
      expect(spy).toHaveBeenCalledTimes(2);
    });

    it("para depois de três desvios", async () => {
      const spy = vi.fn(async () => desvio("/de-novo"));
      vi.stubGlobal("fetch", spy);
      await expect(fetchWahaMedia(`${WAHA_BASE}/api/files/x.jpg`)).rejects.toThrow("waha_media_302");
      expect(spy).toHaveBeenCalledTimes(4);
    });
  });

  describe("endereço anunciado", () => {
    it.each([
      "http://x//evil.com/a",
      "http://x//evil.com/api/files/a.jpg",
      "http://x/\\evil.com/a",
      "foo://x/\\evil.com/a",
      "http://x/a/..//evil.com/b",
      "http://x/api/files/../sessions",
      "http://x/api/files/%2e%2e/sessions",
      "foo://x/api/files/..\\sessions",
      "http://x/api/files/..%2fsessions",
      "http://x/api/files/..%5Csessions",
      "http://x/api/sessions?all=true",
      "http://x/api/filesx/a.jpg",
      "data:image/png;base64,AAAA",
    ])("%s é recusado sem nenhuma requisição", async (anunciado) => {
      const spy = vi.fn(async () => new Response(new Uint8Array([1])));
      vi.stubGlobal("fetch", spy);
      await expect(fetchWahaMedia(anunciado)).rejects.toThrow("waha_media_untrusted_host");
      expect(spy).not.toHaveBeenCalled();
    });

    it.each([
      ["http://waha.interno", "http://x//api/files/s/a.jpg?q=1", "http://waha.interno/api/files/s/a.jpg?q=1"],
      ["http://waha.interno", "http://x/api/files/s/true_55%40c.us_A.jpg", "http://waha.interno/api/files/s/true_55%40c.us_A.jpg"],
      ["https://host/waha", "http://localhost:3000/api/files/s/a.jpg", "https://host/waha/api/files/s/a.jpg"],
      ["https://host/waha/", "https://host/waha/api/files/s/a.jpg", "https://host/waha/api/files/s/a.jpg"],
    ])("base %s, anúncio %s: busca %s com a chave", async (base, anunciado, esperado) => {
      vi.stubEnv("WAHA_API_BASE_URL", base);
      const spy = vi.fn(async (_url: string, _init: RequestInit) => new Response(new Uint8Array([1])));
      vi.stubGlobal("fetch", spy);
      await fetchWahaMedia(anunciado);
      expect(spy.mock.calls[0]).toEqual([esperado, expect.objectContaining({ headers: { "X-Api-Key": "hash123" } })]);
    });
  });

  it("mapeia mediaUrl malformada p/ waha_media_untrusted_host", async () => {
    await expect(fetchWahaMedia("not-a-url")).rejects.toThrow("waha_media_untrusted_host");
  });
});
