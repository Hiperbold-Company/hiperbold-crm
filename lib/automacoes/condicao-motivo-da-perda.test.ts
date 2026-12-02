import { describe, expect, it } from "vitest";

import { conditionCheckSchema } from "@/lib/followup/graph-schema";

import { avaliarRegraNova } from "./condicoes";
import type { FatosDaAutomacao, NegocioDosFatos } from "./fatos";
import { fraseDaRegraNova } from "./vocabulario";

/**
 * «Motivo da perda» nas AUTOMAÇÕES visuais: a mesma régua da condição do follow-up — comparado pela
 * chave do motivo, só o negócio PERDIDO tem motivo, e o desconhecido nunca satisfaz «não é».
 */
const AGORA = new Date("2026-12-02T12:00:00.000Z");

function negocio(over: Partial<NegocioDosFatos> = {}): NegocioDosFatos {
  return {
    id: "n1",
    title: "Negócio",
    pipeline_id: "f1",
    stage_id: "e1",
    status: "lost",
    value_cents: null,
    owner_user_id: null,
    source: "",
    tags: [],
    expected_close_date: null,
    custom_fields: {},
    lost_reason: "price",
    ...over,
  };
}

function fatos(n: NegocioDosFatos | null): FatosDaAutomacao {
  return { contato: null, negocio: n, negocios: n ? [n] : [], vars: {} } as unknown as FatosDaAutomacao;
}

function avaliar(op: "eq" | "neq", value: string, n: NegocioDosFatos | null) {
  return avaliarRegraNova({ kind: "lost_reason", op, value }, fatos(n), { agora: AGORA, fuso: null } as never);
}

describe("automações — condição «Motivo da perda»", () => {
  it("o schema aceita a regra (rascunho com valor vazio também)", () => {
    expect(conditionCheckSchema.safeParse({ kind: "lost_reason", op: "neq", value: "Preço" }).success).toBe(true);
    expect(conditionCheckSchema.safeParse({ kind: "lost_reason", op: "eq", value: "" }).success).toBe(true);
    expect(conditionCheckSchema.safeParse({ kind: "lost_reason", op: "contains", value: "x" }).success).toBe(false);
  });

  it("compara pela chave: `price` gravado e «Preço» escolhido são o mesmo motivo", () => {
    expect(avaliar("eq", "Preço", negocio())).toBe(true);
    expect(avaliar("neq", "Preço", negocio())).toBe(false);
    expect(avaliar("neq", "other", negocio())).toBe(true);
  });

  it("negócio aberto (reaberto, com a coluna sobrando), sem motivo ou sem negócio: «não» nas duas formas", () => {
    for (const n of [negocio({ status: "open" }), negocio({ lost_reason: null }), null]) {
      expect(avaliar("eq", "price", n)).toBe(false);
      expect(avaliar("neq", "price", n)).toBe(false);
    }
  });

  it("regra sem motivo escolhido não vale para ninguém", () => {
    expect(avaliar("neq", "  ", negocio())).toBe(false);
  });

  it("a frase mostra o rótulo do motivo canônico", () => {
    expect(fraseDaRegraNova({ kind: "lost_reason", op: "neq", value: "price" }, {})).toBe("O motivo da perda não é “Preço”");
  });
});
