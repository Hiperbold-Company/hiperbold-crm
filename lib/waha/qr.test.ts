import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";

import { afterAll, afterEach, beforeAll, expect, it, vi } from "vitest";

import { respostaComOQr } from "./qr";

let waha: Server;
let url = "";

beforeAll(async () => {
  waha = createServer((req, res) => {
    if (req.url!.includes("/mudo/")) return;
    if (req.url!.includes("/pela-metade/")) return void res.writeHead(200).write("x");
    if (req.url!.includes("/sem-sessao/")) return void res.writeHead(404).end();
    res.writeHead(200, { "content-type": "image/png" }).end("qr");
  });
  await new Promise<void>((r) => waha.listen(0, "127.0.0.1", r));
  url = `http://127.0.0.1:${(waha.address() as AddressInfo).port}`;
});
afterAll(() => {
  waha.closeAllConnections();
  waha.close();
});
afterEach(() => void vi.restoreAllMocks());

it("repassa a imagem e o código de recusa", async () => {
  const res = await respostaComOQr(url, "k", "ok");
  expect([res.status, res.headers.get("content-type"), await res.text()]).toEqual([200, "image/png", "qr"]);
  expect((await respostaComOQr(url, "k", "sem-sessao")).status).toBe(404);
});

it.each(["mudo", "pela-metade"])("WAHA %s vira 504 no prazo, em vez de segurar a tela", async (sessao) => {
  const real = AbortSignal.timeout.bind(AbortSignal);
  const prazo = vi.spyOn(AbortSignal, "timeout").mockImplementation(() => real(100));
  expect((await respostaComOQr(url, "k", sessao)).status).toBe(504);
  expect(prazo).toHaveBeenCalledWith(15_000);
});
