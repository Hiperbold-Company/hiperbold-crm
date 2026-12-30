import { describe, expect, it, vi } from "vitest";

import { enviarProdutos, TETO_DO_ENVIO_MS, type ProdutoParaEnvio } from "./enviar-produtos";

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

  it("canal desconectado: a mensagem fica na fila e conta como enviada", async () => {
    const r = await enviarProdutos(produtos.slice(0, 1), deps({ enviar: vi.fn(async () => ({ status: "queued" })) }));
    expect(r[0]).toMatchObject({ situacao: "enviado", na_fila: true });
  });
});
