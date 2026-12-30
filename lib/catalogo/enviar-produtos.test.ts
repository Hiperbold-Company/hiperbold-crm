import { afterEach, describe, expect, it, vi } from "vitest";

import { JANELA_DA_RESERVA_MS } from "@/lib/api/idempotency";

import { enviarProdutos, LIMITE_DA_RESPOSTA_MS, TETO_DO_ENVIO_MS, type ProdutoParaEnvio } from "./enviar-produtos";

const produtos: ProdutoParaEnvio[] = ["a", "b", "c"].map((id) => ({ id, nome: id, texto: `texto ${id}` }));

function deps(extra: Partial<Parameters<typeof enviarProdutos>[1]> = {}) {
  return {
    prepararFotos: async () => ({ fotos: [], tinha: 0 }),
    enviar: vi.fn(async () => ({ status: "sent" })),
    limiteDaLegenda: 1024,
    pausa: () => 1500,
    sleep: vi.fn(async (_ms: number) => {}),
    agora: () => 0,
    ...extra,
  };
}

describe("enviarProdutos", () => {
  afterEach(() => vi.useRealTimers());

  it("espera a pausa do número entre um produto e outro, e não antes do primeiro", async () => {
    const d = deps();
    await enviarProdutos(produtos, d);
    expect(vi.mocked(d.sleep).mock.calls).toEqual([[1500], [1500]]);
  });

  it("passou do teto de tempo: os que faltam não começam e voltam como `tempo`", async () => {
    let relogio = 0;
    const d = deps({
      agora: () => relogio,
      enviar: vi.fn(async () => {
        relogio += TETO_DO_ENVIO_MS;
        return { status: "sent" };
      }),
    });
    const r = await enviarProdutos(produtos, d);
    expect(r.map((p) => [p.situacao, p.motivo])).toEqual([
      ["enviado", null],
      ["nao_enviado", "tempo"],
      ["nao_enviado", "tempo"],
    ]);
  });

  it("pausa que não cabe no teto: para antes de dormir, entre produtos e entre fotos", async () => {
    const d = deps({ pausa: () => 600_000 });
    const r = await enviarProdutos(produtos, d);
    expect(r.map((p) => [p.situacao, p.motivo])).toEqual([
      ["enviado", null],
      ["nao_enviado", "tempo"],
      ["nao_enviado", "tempo"],
    ]);

    const fotos = ["x", "y"].map((n) => ({ storagePath: n, mime: "image/jpeg" }));
    const f = deps({ pausa: () => 600_000, prepararFotos: async () => ({ fotos, tinha: 2 }) });
    const [um] = await enviarProdutos(produtos.slice(0, 1), f);
    expect(um).toMatchObject({ situacao: "parcial", motivo: "tempo", fotos_previstas: 2, fotos_enviadas: 1 });
    expect([d.sleep, f.sleep].map((s) => vi.mocked(s).mock.calls.length)).toEqual([0, 0]);
  });

  it("canal que não responde: devolve `incerto` antes de a reserva da chave vencer", async () => {
    vi.useFakeTimers();
    const d = deps({ agora: Date.now, enviar: vi.fn(() => new Promise<never>(() => {})) });
    const pronto = vi.fn();
    const envio = enviarProdutos(produtos, d).then((r) => (pronto(), r));
    await vi.advanceTimersByTimeAsync(LIMITE_DA_RESPOSTA_MS);
    expect(pronto).toHaveBeenCalled();
    expect(LIMITE_DA_RESPOSTA_MS).toBeLessThan(JANELA_DA_RESERVA_MS);
    // 30 s é o prazo de um envio pela API não oficial.
    expect(TETO_DO_ENVIO_MS + 30_000).toBeLessThanOrEqual(LIMITE_DA_RESPOSTA_MS);
    expect((await envio).map((p) => p.situacao)).toEqual(["incerto", "nao_enviado", "nao_enviado"]);
  });

  it("erro que não é recusa do handler, logo na primeira: `incerto`, sem lançar e soltar a chave", async () => {
    const d = deps({ enviar: vi.fn(async () => Promise.reject(new Error("fetch failed"))) });
    expect((await enviarProdutos(produtos.slice(0, 1), d))[0]).toMatchObject({ situacao: "incerto" });
  });

  it("canal desconectado: a mensagem fica na fila e conta como enviada", async () => {
    const r = await enviarProdutos(produtos.slice(0, 1), deps({ enviar: vi.fn(async () => ({ status: "queued" })) }));
    expect(r[0]).toMatchObject({ situacao: "enviado", na_fila: true });
  });
});
