/**
 * Feed e WhatsApp convivem na mesma empresa: cada rodada só enxerga os produtos da própria origem,
 * senão a leitura de um desativaria o catálogo do outro inteiro.
 */
import { describe, expect, it } from "vitest";

import { planejarRodada } from "@/lib/catalogo/feed";
import { lerProdutosDoFeed } from "@/lib/catalogo/produtos-do-feed";
import { lojaEmMemoria, ORG, OUTRA_ORG, produtoGravado } from "@/tests/unit/helpers/loja-do-whatsapp";

const banco = lojaEmMemoria({
  produtos: [
    produtoGravado("1", { id: "a" }),
    produtoGravado("2", { id: "b", origem: "feed" }),
    // A planilha reescreve `origem` do produto do feed que ela atualiza: continua sendo do feed.
    produtoGravado("3", { id: "c", origem: "planilha" }),
    produtoGravado("4", { id: "d", organization_id: OUTRA_ORG }),
  ],
}) as never;

async function vistos(origem?: "feed" | "whatsapp") {
  const lidos = await lerProdutosDoFeed(banco, ORG, origem);
  if (!lidos.ok) throw new Error(lidos.erro);
  return lidos.produtos;
}

describe("origem dos produtos sincronizados", () => {
  it("o WhatsApp só vê os dele", async () => {
    expect((await vistos("whatsapp")).map((p) => p.id_externo)).toEqual(["1"]);
  });

  it("o feed vê os dele e não desativa os do WhatsApp", async () => {
    const existentes = await vistos();
    expect(existentes.map((p) => p.id_externo)).toEqual(["2", "3"]);
    const plano = planejarRodada([{ id: "2", nome: "Produto 2", preco: "10,00" }], { existentes });
    expect(plano.desativar.map((d) => d.id_externo)).toEqual(["3"]);
  });
});
