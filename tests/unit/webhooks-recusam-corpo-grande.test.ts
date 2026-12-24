/**
 * Todo webhook público recusa com 413 o corpo acima do teto, lendo em FLUXO: 9 MB
 * nos canais de mensagem, 5 MB no canal da instalação, 4 MB no Instagram e no Messenger,
 * 1 MB em loja e cobrança. O corpo dentro do teto chega à
 * conferência da assinatura byte a byte igual ao que o remetente mandou.
 *
 * O cliente do banco lança ao ser usado: a recusa por tamanho nas rotas de loja vem
 * antes de qualquer consulta.
 */
import { createHmac } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ consultas: 0, recebido: null as string | null }));
vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => ({
    from: () => {
      h.consultas += 1;
      throw new Error("consultou o banco");
    },
  }),
}));
vi.mock("@/lib/instalacao/modulos", () => ({ moduloLigado: async () => true }));
vi.mock("@/lib/cobranca/configuracao", () => ({ segredoDoWebhook: async () => "segredo" }));
vi.mock("@/lib/cobranca/provedores", () => ({
  adaptador: () => ({
    verificarWebhook: (corpo: string) => {
      h.recebido = corpo;
      throw new Error("chegou à assinatura");
    },
  }),
}));
vi.mock("@/lib/ai/dispatcher/rate-limit", () => ({ checkRateLimit: async () => ({ allowed: true }) }));
vi.mock("@/lib/channels/entrada-da-instalacao", () => ({
  resolverEntradaDaInstalacao: async (_db: unknown, corpo: string) => {
    h.recebido = corpo;
    return { tipo: "recusa", status: 401, motivo: "bad_signature" };
  },
}));

import { POST as canalDaInstalacao } from "@/app/api/v1/webhooks/canal-da-instalacao/route";
import { POST as cobranca } from "@/app/api/v1/webhooks/cobranca/[provedor]/route";
import { POST as metaSocial } from "@/app/api/v1/webhooks/meta-social/route";
import { POST as evento } from "@/app/api/v1/webhooks/nuvemshop/[event]/route";
import { POST as dataRequest } from "@/app/api/v1/webhooks/nuvemshop/customer-data-request/route";
import { POST as customerRedact } from "@/app/api/v1/webhooks/nuvemshop/customer-redact/route";
import { POST as storeRedact } from "@/app/api/v1/webhooks/nuvemshop/store-redact/route";
import { TETO_DO_AVISO_DE_CANAL } from "@/lib/http/corpo-com-limite";

const MB = 1024 * 1024;

/** Corpo em pedaços de 64 KB, sem `content-length`; conta quanto o servidor puxou. */
function emFluxo(tamanho: number) {
  const pedaco = new Uint8Array(64 * 1024).fill(0x61);
  const estado = { enviados: 0 };
  const body = new ReadableStream<Uint8Array>({
    pull(c) {
      if (estado.enviados >= tamanho) return c.close();
      estado.enviados += pedaco.byteLength;
      c.enqueue(pedaco);
    },
  });
  return { estado, req: { headers: new Headers(), body } as never };
}
const ctx = <T,>(params: T) => ({ params: Promise.resolve(params) });

const ROTAS: Array<[string, number, (req: never) => Promise<Response>]> = [
  ["nuvemshop/[event]", 1, (r) => evento(r, ctx({ event: "order-created" }))],
  ["nuvemshop/customer-redact", 1, (r) => customerRedact(r)],
  ["nuvemshop/customer-data-request", 1, (r) => dataRequest(r)],
  ["nuvemshop/store-redact", 1, (r) => storeRedact(r)],
  ["cobranca/[provedor]", 1, (r) => cobranca(r, ctx({ provedor: "stripe" }))],
  ["canal-da-instalacao", 5, (r) => canalDaInstalacao(r)],
  ["meta-social", 4, (r) => metaSocial(r)],
];

beforeEach(() => {
  h.consultas = 0;
  h.recebido = null;
});

describe("corpo acima do teto", () => {
  it.each(ROTAS)("%s: sem tamanho declarado, para de ler em %i MB e responde 413", async (_nome, teto, chamar) => {
    const { estado, req } = emFluxo((teto + 20) * MB);
    const res = await chamar(req);
    expect(res.status).toBe(413);
    expect(estado.enviados).toBeLessThan((teto + 1) * MB);
    expect(h.consultas).toBe(0);
  });

  it.each(ROTAS)("%s: tamanho declarado acima do teto é 413 sem ler nada", async (_nome, teto, chamar) => {
    const body = new ReadableStream({ pull: () => Promise.reject(new Error("leu o corpo")) }, { highWaterMark: 0 });
    const headers = new Headers({ "content-length": String(teto * MB + 1) });
    expect((await chamar({ headers, body } as never)).status).toBe(413);
  });
});

describe("corpo dentro do teto", () => {
  const CRU = '{ "id":"evt_1",  "nome":"José 🙂",\n"x":1 }';
  const pedido = (texto: string) =>
    new Request("https://crm.test/x", { method: "POST", body: texto, headers: { "stripe-signature": "x" } }) as never;

  it("a assinatura é conferida sobre o corpo cru idêntico", async () => {
    await expect(cobranca(pedido(CRU), ctx({ provedor: "stripe" }))).rejects.toThrow("chegou à assinatura");
    expect(createHmac("sha256", "s").update(h.recebido!).digest("hex")).toBe(
      createHmac("sha256", "s").update(CRU).digest("hex"),
    );
    h.recebido = null;
    expect((await canalDaInstalacao(pedido(CRU))).status).toBe(401);
    expect(h.recebido).toBe(CRU);
  });

  it("exatamente 5 MB ainda passa no canal da instalação", async () => {
    expect((await canalDaInstalacao(pedido("x".repeat(5 * MB)))).status).toBe(401);
    expect(h.recebido).toHaveLength(5 * MB);
  });

  it("o teto de canal fica abaixo dos 10 MB em que o Next corta o corpo em silêncio", () => {
    expect(TETO_DO_AVISO_DE_CANAL).toBeLessThan(10 * MB);
  });
});
