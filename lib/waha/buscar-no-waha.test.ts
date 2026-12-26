/** Servidores HTTP de verdade: o que se mede é a quem a chave chegou. */
import { createServer, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";

import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import { buscarNoWaha } from "./buscar-no-waha";
import { WahaClient } from "./client";

const CHAVE = { "X-Api-Key": "k" };
const recebidos: Array<{ quem: "waha" | "outro"; metodo?: string; url?: string; chave: IncomingMessage["headers"][string] }> = [];
let waha: Server;
let outro: Server;
let urlWaha = "";
let urlOutro = "";

beforeAll(async () => {
  const anotar = (quem: "waha" | "outro", req: IncomingMessage) =>
    recebidos.push({ quem, metodo: req.method, url: req.url, chave: req.headers["x-api-key"] });
  outro = createServer((req, res) => (anotar("outro", req), res.end("{}")));
  await new Promise<void>((r) => outro.listen(0, "127.0.0.1", r));
  urlOutro = `http://127.0.0.1:${(outro.address() as AddressInfo).port}`;
  waha = createServer((req, res) => {
    anotar("waha", req);
    const [, codigo, destino] = /^\/(30\d)\/(.*)$/.exec(req.url!) ?? [];
    if (codigo) res.writeHead(Number(codigo), { location: destino === "fora" ? `${urlOutro}/x` : `/${destino}` }).end();
    else if (req.url!.startsWith("/api/")) res.writeHead(302, { location: `${urlOutro}/x` }).end();
    else res.end("ok");
  });
  await new Promise<void>((r) => waha.listen(0, "127.0.0.1", r));
  urlWaha = `http://127.0.0.1:${(waha.address() as AddressInfo).port}`;
});
afterAll(() => {
  waha.close();
  outro.close();
});
afterEach(() => {
  recebidos.length = 0;
  vi.unstubAllGlobals();
});

describe("buscarNoWaha", () => {
  it.each([301, 302, 303, 307, 308])("%i para outro servidor volta como está, sem a chave sair", async (codigo) => {
    const res = await buscarNoWaha(`${urlWaha}/${codigo}/fora`, { method: "POST", body: "{}", headers: CHAVE });
    expect([res.ok, res.status]).toEqual([false, codigo]);
    expect(recebidos.map((r) => r.quem)).toEqual(["waha"]);
  });

  it("desvio para fora no segundo salto também para", async () => {
    expect((await buscarNoWaha(`${urlWaha}/302/302/fora`, { headers: CHAVE })).status).toBe(302);
    expect(recebidos.map((r) => r.quem)).toEqual(["waha", "waha"]);
  });

  it.each([301, 302, 303])("%i num POST volta como está: virar GET daria 200 sem a mensagem ter saído", async (codigo) => {
    const res = await buscarNoWaha(`${urlWaha}/${codigo}/fim`, { method: "POST", body: "{}", headers: CHAVE });
    expect([res.ok, res.status]).toEqual([false, codigo]);
    expect(recebidos.map((r) => r.metodo)).toEqual(["POST"]);
  });

  it.each([
    [307, "POST"],
    [308, "POST"],
    [302, "GET"],
    [303, "GET"],
  ])("%i num %s, no próprio WAHA, segue com a chave e o mesmo método", async (codigo, method) => {
    const body = method === "POST" ? "{}" : undefined;
    const res = await buscarNoWaha(`${urlWaha}/${codigo}/fim`, { method, body, headers: CHAVE });
    expect(await res.text()).toBe("ok");
    expect(recebidos[1]).toEqual({ quem: "waha", metodo: method, url: "/fim", chave: "k" });
  });

  it("http para https no mesmo nome segue com a chave; para de seguir em três saltos", async () => {
    const spy = vi.fn(async (_url: string | URL, _init: RequestInit) =>
      new Response(null, { status: 301, headers: { location: "https://waha.interno/api/x" } }),
    );
    vi.stubGlobal("fetch", spy);
    expect((await buscarNoWaha("http://waha.interno/api/x", { headers: CHAVE })).status).toBe(301);
    expect(spy).toHaveBeenCalledTimes(4);
    expect([String(spy.mock.calls[1]![0]), spy.mock.calls[1]![1].headers]).toEqual(["https://waha.interno/api/x", CHAVE]);
  });
});

describe("WahaClient", () => {
  it("leitura e envio desviados para outro servidor falham, e a chave não sai", async () => {
    const cliente = new WahaClient(urlWaha, "k");
    await expect(cliente.getServerVersion()).rejects.toThrow("waha_version_302");
    await expect(cliente.startSession("s")).rejects.toThrow(/302/);
    expect(recebidos.length).toBeGreaterThan(1);
    expect(recebidos.filter((r) => r.quem === "outro")).toEqual([]);
  });
});
