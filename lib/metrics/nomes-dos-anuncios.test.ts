import { describe, expect, it, vi } from "vitest";

import type { LinhaDeAnuncio } from "@/hooks/metrics/useDesempenho";
import { comNomesDosAnuncios } from "./nomes-dos-anuncios";

vi.mock("@/lib/logger", () => ({ logger: { warn: vi.fn() } }));

const linha = (x: Partial<LinhaDeAnuncio>): LinhaDeAnuncio => ({
  chave: null, anuncio_id: null, nome: null, campanha: null,
  total: 1, ganhos: 0, perdidos: 0, abertos: 1, valor_ganho_cents: 0, taxa_de_ganho: 0, ...x,
});

/** Cache falso que FILTRA de verdade: sem o `.eq` da organização, a linha da outra vence. */
function banco(erro = false) {
  const cache = [
    { organization_id: "org-a", platform: "meta_ads", ad_id: "12345678", ad_name: "Nome A", campaign_name: "Campanha A" },
    { organization_id: "org-b", platform: "meta_ads", ad_id: "12345678", ad_name: "Nome B", campaign_name: "Campanha B" },
  ];
  const pedidos: string[][] = [];
  const consulta = (linhas: Array<Record<string, unknown>>) => ({
    eq: (c: string, v: string) => consulta(linhas.filter((l) => l[c] === v)),
    in: async (c: string, v: string[]) => {
      pedidos.push(v);
      return erro ? { data: null, error: { message: "fora do ar" } } : { data: linhas.filter((l) => v.includes(String(l[c]))), error: null };
    },
  });
  return { pedidos, db: { from: () => ({ select: () => consulta(cache) }) } as never };
}

describe("nomes dos anúncios", () => {
  it("usa o nome da PRÓPRIA organização, também quando a UTM trouxe o id", async () => {
    const { db } = banco();
    const r = await comNomesDosAnuncios(db, "org-a", [
      linha({ chave: "12345678", anuncio_id: "12345678", nome: "Fale conosco" }),
      linha({ chave: "12345678", nome: "12345678" }),
      linha({ chave: "video novo", nome: "Video Novo" }),
    ]);
    expect(r.map((l) => [l.nome, l.campanha])).toEqual([
      ["Nome A", "Campanha A"],
      ["Nome A", "Campanha A"],
      ["Video Novo", null],
    ]);
  });

  it("cache fora do ar: a tabela sai com o que o banco já trouxe", async () => {
    const linhas = [linha({ chave: "12345678", anuncio_id: "12345678", nome: "Fale conosco" })];
    expect(await comNomesDosAnuncios(banco(true).db, "org-a", linhas)).toEqual(linhas);
  });

  it("sem id nenhum não consulta", async () => {
    const { db, pedidos } = banco();
    await comNomesDosAnuncios(db, "org-a", [linha({ chave: "carrossel", nome: "Carrossel" })]);
    expect(pedidos).toEqual([]);
  });
});
