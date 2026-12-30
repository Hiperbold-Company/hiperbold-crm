import { beforeEach, describe, expect, it, vi } from "vitest";

import type { PlanoDaRodada } from "@/lib/catalogo/feed";
import { aplicarPlano, type BancoDoFeed, type CamposDoUpdate, type LinhaDoProduto } from "@/lib/catalogo/feed-aplicacao";
import type { RedeDoFeed } from "@/lib/catalogo/rede-do-feed";

/**
 * APLICAR O PLANO — o que acontece com o BUCKET (achado ALTA 1 da auditoria de 03/12).
 *
 * As duas fronteiras de verdade são trocadas, e nada do código do catálogo: o Storage (o bucket
 * de mentira guarda o que subiu e o que foi apagado) e a rede (a foto devolve bytes de PNG). O que
 * se mede é o estado final do bucket: só o que a linha referencia continua lá.
 */

const ORG = "11111111-1111-4111-8111-111111111111";
const PRODUTO = "22222222-2222-4222-8222-222222222222";
const ANTIGO_1 = `${ORG}/${PRODUTO}/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa.jpg`;
const ANTIGO_2 = `${ORG}/${PRODUTO}/bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb.jpg`;
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);

const bucket = vi.hoisted(() => ({ arquivos: new Set<string>(), apagados: [] as string[] }));

vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => ({
    storage: {
      from: () => ({
        upload: async (caminho: string) => {
          bucket.arquivos.add(caminho);
          return { error: null };
        },
        remove: async (caminhos: string[]) => {
          for (const c of caminhos) {
            bucket.arquivos.delete(c);
            bucket.apagados.push(c);
          }
          return { error: null };
        },
      }),
    },
  }),
}));

const redeDeFotos = (): RedeDoFeed & { buscar: ReturnType<typeof vi.fn> } => ({
  resolverHost: async () => ["203.0.113.10"],
  buscar: vi.fn(async () => new Response(PNG, { status: 200, headers: { "content-type": "image/png" } })),
});

function banco(opcoes: { falharUpdate?: boolean } = {}) {
  const updates: { id: string; campos: CamposDoUpdate }[] = [];
  const inserts: LinhaDoProduto[] = [];
  const b: BancoDoFeed = {
    criar: async (linha) => {
      inserts.push(linha);
      return null;
    },
    atualizar: async (id, campos) => {
      updates.push({ id, campos });
      return opcoes.falharUpdate ? "permission denied" : null;
    },
    desativar: async () => null,
  };
  return { b, updates, inserts };
}

const planoVazio = (): PlanoDaRodada => ({
  criar: [],
  atualizar: [],
  desativar: [],
  inalterados: 0,
  errosPorItem: [],
  recusa: null,
});

const URLS = ["https://cdn.revenda.example/nova-1.png", "https://cdn.revenda.example/nova-2.png"];

const ctx = (extra: Record<string, unknown> = {}) => ({
  orgId: ORG,
  moeda: "BRL",
  t: (x: string) => x,
  requestId: "req",
  ...extra,
});

beforeEach(() => {
  bucket.arquivos = new Set([ANTIGO_1, ANTIGO_2]);
  bucket.apagados = [];
});

describe("aplicarPlano — fotos do feed e o bucket", () => {
  it("troca de fotos: grava caminhos E origem juntos, e só DEPOIS do update apaga os antigos", async () => {
    const { b, updates } = banco();
    const plano = planoVazio();
    plano.atualizar.push({
      id: PRODUTO,
      id_externo: "SKU-1",
      campos: { fotos: URLS },
      mudou: ["fotos"],
      fotosAnteriores: [ANTIGO_1, ANTIGO_2],
    });

    const r = await aplicarPlano(b, plano, ctx({ rede: redeDeFotos() }));

    expect(r.atualizados).toEqual(["SKU-1"]);
    expect(updates).toHaveLength(1);
    const { campos } = updates[0]!;
    expect(campos.fotos_origem).toEqual(URLS);
    expect(campos.fotos).toHaveLength(2);
    // O bucket termina EXATAMENTE com o que a linha referencia.
    expect([...bucket.arquivos].sort()).toEqual([...campos.fotos!].sort());
    expect(bucket.apagados.sort()).toEqual([ANTIGO_1, ANTIGO_2].sort());
  });

  it("update que falha: os antigos ficam (a linha ainda aponta para eles) e os novos saem", async () => {
    const { b } = banco({ falharUpdate: true });
    const plano = planoVazio();
    plano.atualizar.push({
      id: PRODUTO,
      id_externo: "SKU-1",
      campos: { fotos: URLS },
      mudou: ["fotos"],
      fotosAnteriores: [ANTIGO_1, ANTIGO_2],
    });

    const r = await aplicarPlano(b, plano, ctx({ rede: redeDeFotos() }));

    expect(r.falhas).toEqual([{ referencia: "SKU-1", motivo: "permission denied" }]);
    expect([...bucket.arquivos].sort()).toEqual([ANTIGO_1, ANTIGO_2].sort());
    expect(bucket.apagados).toHaveLength(2);
    expect(bucket.apagados).not.toContain(ANTIGO_1);
  });

  it("criação grava a origem das fotos ao lado dos caminhos", async () => {
    const { b, inserts } = banco();
    const plano = planoVazio();
    plano.criar.push({
      id_externo: "SKU-2",
      codigo: "SKU-2",
      nome: "Cabo",
      descricao: null,
      preco_cents: 100,
      fotos: [URLS[0]!],
      quantidade: null,
    });

    await aplicarPlano(b, plano, ctx({ rede: redeDeFotos() }));

    expect(inserts[0]!.fotos_origem).toEqual([URLS[0]]);
    expect(inserts[0]!.fotos).toHaveLength(1);
  });

  it("a foto do feed vai pela conexão no IP validado (https sempre)", async () => {
    const { b } = banco();
    const rede = redeDeFotos();
    const plano = planoVazio();
    plano.criar.push({
      id_externo: "SKU-3",
      codigo: "SKU-3",
      nome: "Cabo",
      descricao: null,
      preco_cents: 100,
      fotos: ["http://cdn.revenda.example/x.png"],
      quantidade: null,
    });

    const r = await aplicarPlano(b, plano, ctx({ rede }));

    expect(r.falhas).toHaveLength(1);
    expect(rede.buscar).not.toHaveBeenCalled();
  });

  it("teto de fotos da rodada: o item que não cabe fica ADIADO, sem escrita e sem download", async () => {
    const { b, inserts } = banco();
    const rede = redeDeFotos();
    const plano = planoVazio();
    for (const id of ["A", "B"]) {
      plano.criar.push({
        id_externo: id,
        codigo: id,
        nome: "Cabo",
        descricao: null,
        preco_cents: 100,
        fotos: URLS,
        quantidade: null,
      });
    }

    const r = await aplicarPlano(b, plano, ctx({ rede, maximoDeFotos: 3 }));

    expect(r.criados).toEqual(["A"]);
    expect(r.adiados).toEqual(["B"]);
    expect(inserts).toHaveLength(1);
    expect(rede.buscar).toHaveBeenCalledTimes(2);
  });

  it("prazo da rodada vencido: tudo a criar e atualizar fica adiado, a desativação roda", async () => {
    const { b, inserts, updates } = banco();
    const desativar = vi.spyOn(b, "desativar");
    const plano = planoVazio();
    plano.criar.push({
      id_externo: "A",
      codigo: "A",
      nome: "Cabo",
      descricao: null,
      preco_cents: 100,
      fotos: null,
      quantidade: null,
    });
    plano.atualizar.push({ id: PRODUTO, id_externo: "B", campos: { preco_cents: 5 }, mudou: ["preco_cents"], fotosAnteriores: [] });
    plano.desativar.push({ id: "p-c", id_externo: "C", nome: "Velho" });

    const r = await aplicarPlano(b, plano, ctx({ prazoFinal: Date.now() - 1 }));

    expect(r.adiados).toEqual(["A", "B"]);
    expect(inserts).toEqual([]);
    expect(updates).toEqual([]);
    expect(desativar).toHaveBeenCalledWith(["p-c"]);
    expect(r.desativados).toEqual(["C"]);
  });

  describe("foto que cai no meio do download", () => {
    const planoDeDois = (): PlanoDaRodada => {
      const plano = planoVazio();
      for (const id of ["A", "B"]) {
        plano.criar.push({
          id_externo: id, codigo: id, nome: "Cabo", descricao: null, preco_cents: 100, quantidade: null,
          fotos: [`https://cdn.revenda.example/${id}-1.png`, `https://cdn.revenda.example/${id}-2.png`],
        });
      }
      return plano;
    };
    /** A 2ª foto de A manda um pedaço e cai. */
    const redeQueCai = (aoCair: () => void = () => undefined): RedeDoFeed => ({
      resolverHost: async () => ["203.0.113.10"],
      buscar: async (url) => {
        if (!url.endsWith("A-2.png")) return new Response(PNG);
        let mandou = false;
        return new Response(
          new ReadableStream({
            pull(c) {
              if (!mandou) {
                mandou = true;
                return c.enqueue(PNG);
              }
              aoCair();
              c.error(new Error("conexão caiu"));
            },
          }),
        );
      },
    });

    it("é falha daquele item, limpa o que subiu e a rodada segue", async () => {
      const { b } = banco();
      bucket.arquivos.clear();
      const r = await aplicarPlano(b, planoDeDois(), ctx({ rede: redeQueCai() }));
      expect(r.falhas.map((f) => f.referencia)).toEqual(["A"]);
      expect(r.criados).toEqual(["B"]);
      expect(r.porUltimo).toEqual(["A"]);
      expect(bucket.arquivos.size).toBe(2);
    });

    it("com o prazo da rodada vencido, o item é adiado, não falha", async () => {
      const { b } = banco();
      const agora = vi.spyOn(Date, "now");
      const base = Date.now();
      const r = await aplicarPlano(
        b,
        planoDeDois(),
        ctx({ prazoFinal: base + 60_000, rede: redeQueCai(() => agora.mockReturnValue(base + 60_001)) }),
      );
      agora.mockRestore();
      expect(r.falhas).toEqual([]);
      expect(r.adiados).toEqual(["A", "B"]);
    });

    it("exceção do banco é falha do item, não da rodada", async () => {
      const { b } = banco();
      vi.spyOn(b, "criar").mockRejectedValueOnce(new Error("rede"));
      const r = await aplicarPlano(b, planoDeDois(), ctx({ rede: redeDeFotos() }));
      expect(r.falhas.map((f) => f.referencia)).toEqual(["A"]);
      expect(r.criados).toEqual(["B"]);
    });
  });
});
