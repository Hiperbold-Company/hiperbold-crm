import { afterEach, describe, expect, it, vi } from "vitest";

import { MAXIMO_DE_ITENS } from "@/lib/catalogo/feed";
import { lerCatalogoDoWhatsApp, MAXIMO_DE_PAGINAS, MOTIVO_DA_LEITURA } from "@/lib/channels/catalogo-do-whatsapp";

const TOKEN = "token-super-secreto";
const creds = { instanceId: "i", baseUrl: "https://servidor.example", token: TOKEN };

/** A rede: uma resposta por página, na ordem. */
function rede(respostas: (unknown | Response | Error)[]) {
  const pedidos: { url: string; corpo: Record<string, unknown>; token: string | null }[] = [];
  const buscar = (async (url: string, init: RequestInit) => {
    pedidos.push({
      url,
      corpo: JSON.parse(String(init.body)) as Record<string, unknown>,
      token: new Headers(init.headers).get("token"),
    });
    const r = respostas[Math.min(pedidos.length, respostas.length) - 1];
    if (r instanceof Error) throw r;
    return r instanceof Response ? r : Response.json(r);
  }) as unknown as typeof fetch;
  return { buscar, pedidos };
}

const pagina = (ids: string[], next?: unknown) => ({
  response: { products: ids.map((id) => ({ id })), ...(next !== undefined ? { next } : {}) },
});

afterEach(() => vi.restoreAllMocks());

describe("lerCatalogoDoWhatsApp", () => {
  it("percorre as páginas pelo `next` e só chama a rota de listar", async () => {
    const { buscar, pedidos } = rede([pagina(["1", "2"], "p2"), pagina(["3"], "p3"), pagina(["4"])]);
    const r = await lerCatalogoDoWhatsApp(creds, "+55 35 90000-0000", { buscar });
    expect(r).toMatchObject({ ok: true, produtos: [{ id: "1" }, { id: "2" }, { id: "3" }, { id: "4" }] });
    expect(pedidos.map((p) => p.corpo)).toEqual([
      { jid: "5535900000000@s.whatsapp.net" },
      { jid: "5535900000000@s.whatsapp.net", after: "p2" },
      { jid: "5535900000000@s.whatsapp.net", after: "p3" },
    ]);
    expect(new Set(pedidos.map((p) => p.url))).toEqual(new Set(["https://servidor.example/business/catalog/list"]));
    expect(pedidos[0]!.token).toBe(TOKEN);
  });

  it.each([
    ["erro na 2ª página", [pagina(["1"], "p2"), new Response("x", { status: 500 })], MOTIVO_DA_LEITURA.semResposta],
    ["queda na 2ª página", [pagina(["1"], "p2"), new Error(`falhou ${TOKEN}`)], MOTIVO_DA_LEITURA.semResposta],
    ["desconectado", [new Response("{}", { status: 401 })], MOTIVO_DA_LEITURA.desconectado],
    ["200 com erro no corpo", [{ error: TOKEN }], MOTIVO_DA_LEITURA.formato],
    ["products ausente", [{ response: {} }], MOTIVO_DA_LEITURA.formato],
    ["products nulo", [{ response: { products: null } }], MOTIVO_DA_LEITURA.formato],
    ["não é JSON", [new Response("<html>")], MOTIVO_DA_LEITURA.formato],
    ["produto com id numérico", [{ response: { products: [{ id: 12345678901234567 }] } }], MOTIVO_DA_LEITURA.formato],
    ["next de outro tipo", [pagina(["1"], { a: 1 })], MOTIVO_DA_LEITURA.formato],
    ["next repetido", [pagina(["1"], "p2")], MOTIVO_DA_LEITURA.incompleto],
  ])("%s derruba a leitura inteira", async (_nome, respostas, motivo) => {
    const log = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const saida = vi.spyOn(process.stdout, "write");
    const r = await lerCatalogoDoWhatsApp(creds, "5535900000000", { buscar: rede(respostas).buscar });
    expect(r).toEqual({ ok: false, motivo });
    expect(JSON.stringify([r, log.mock.calls, saida.mock.calls])).not.toContain(TOKEN);
  });

  it("para no teto de páginas sem devolver catálogo pela metade", async () => {
    const { buscar, pedidos } = rede(Array.from({ length: MAXIMO_DE_PAGINAS + 5 }, (_, i) => pagina([`${i}`], `p${i}`)));
    const r = await lerCatalogoDoWhatsApp(creds, "5535900000000", { buscar });
    expect(r).toEqual({ ok: false, motivo: MOTIVO_DA_LEITURA.incompleto });
    expect(pedidos).toHaveLength(MAXIMO_DE_PAGINAS);
  });

  it("páginas que cabem uma a uma, mas passam de 16 MB somadas, derrubam a leitura", async () => {
    const pesada = (i: number) => ({
      response: { products: [{ id: `${i}`, description: "x".repeat(6 * 1024 * 1024) }], next: `p${i}` },
    });
    const { buscar, pedidos } = rede([1, 2, 3, 4].map(pesada));
    const r = await lerCatalogoDoWhatsApp(creds, "5535900000000", { buscar });
    expect(r).toEqual({ ok: false, motivo: MOTIVO_DA_LEITURA.grandeDemais });
    expect(pedidos).toHaveLength(3);
  });

  it("produtos demais derrubam a leitura", async () => {
    const ids = Array.from({ length: MAXIMO_DE_ITENS + 1 }, (_, i) => `${i}`);
    const r = await lerCatalogoDoWhatsApp(creds, "5535900000000", { buscar: rede([pagina(ids)]).buscar });
    expect(r).toEqual({ ok: false, motivo: MOTIVO_DA_LEITURA.grandeDemais });
  });

  it("sem número de telefone não chama ninguém", async () => {
    const { buscar, pedidos } = rede([pagina([])]);
    expect(await lerCatalogoDoWhatsApp(creds, "", { buscar })).toEqual({ ok: false, motivo: MOTIVO_DA_LEITURA.semNumero });
    expect(pedidos).toEqual([]);
  });
});
