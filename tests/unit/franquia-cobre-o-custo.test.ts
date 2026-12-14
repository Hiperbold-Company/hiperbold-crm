import { readFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

import { custoConservadorCents, precoDoMaisCaroDaLista } from "@/lib/agent-engine/edge/llm/custo-conservador";
import { costCents, type TokenUsage } from "@/lib/agent-engine/edge/llm/pricing";
import { IDS_COM_FAIXA } from "@/lib/ai/faixa-de-custo";
import { TOKENS_DA_FRANQUIA_POR_USD, debitoDaChamada, tokensDoCusto } from "@/lib/billing/tokens/franquia";

const RAIZ = path.resolve(__dirname, "../..");
const MIGRATION = "supabase/migrations/20261209180000_1245_franquia_cobre_o_custo_real.sql";

/** A fórmula de fn_billing_tokens_ponderados com os pesos padrão (cache 10, propósito 100). */
function ponderados(u: TokenUsage): number {
  return Math.ceil(Math.max(u.inputTokens - u.cacheReadTokens, 0) + u.outputTokens + u.cacheReadTokens * 0.1);
}

/** Um turno típico de agente: prompt grande quase todo em cache, resposta curta. */
const TURNO: TokenUsage = { inputTokens: 12_000, outputTokens: 400, cacheReadTokens: 9_000, cacheWriteTokens: 0 };

describe("a constante da franquia", () => {
  it("1.000.000 de tokens por US$ 1, igual no TypeScript e no banco (migration e baseline)", () => {
    expect(TOKENS_DA_FRANQUIA_POR_USD).toBe(1_000_000);
    for (const arquivo of [MIGRATION, "supabase/baseline.sql"]) {
      const s = readFileSync(path.join(RAIZ, arquivo), "utf8");
      const i = s.lastIndexOf("create or replace function public.fn_billing_tokens_da_franquia_por_usd()");
      expect(i, arquivo).toBeGreaterThan(-1);
      const corpo = s.slice(i, s.indexOf("$$;", i));
      expect(corpo.match(/select\s+(\d+)/)?.[1], arquivo).toBe(String(TOKENS_DA_FRANQUIA_POR_USD));
    }
  });
});

describe("débito = maior entre tokens ponderados e custo × 1.000.000", () => {
  it("Luna: o custo em tokens fica abaixo dos ponderados, então o débito é o ponderado", () => {
    const custo = costCents("openai/gpt-6-luna", TURNO)!;
    expect(custo).toBeGreaterThan(0);
    expect(tokensDoCusto(custo)).toBeLessThan(ponderados(TURNO));
    expect(debitoDaChamada({ tokensPonderados: ponderados(TURNO), costCents: custo })).toBe(ponderados(TURNO));
  });

  it("modelo caro (Opus 5.5): o débito é o custo × 1.000.000", () => {
    const custo = costCents("anthropic/claude-opus-5.5", TURNO)!;
    expect(tokensDoCusto(custo)).toBeGreaterThan(ponderados(TURNO));
    expect(debitoDaChamada({ tokensPonderados: ponderados(TURNO), costCents: custo })).toBe(
      Math.ceil((custo / 100) * 1_000_000 - 1e-9),
    );
  });

  it("2 centavos = 20.000 tokens; 0,00011 centavo = 2 (para cima); custo nulo = só os ponderados", () => {
    expect(tokensDoCusto(2)).toBe(20_000);
    expect(tokensDoCusto(0.00011)).toBe(2);
    expect(debitoDaChamada({ tokensPonderados: 50, costCents: null })).toBe(50);
    expect(debitoDaChamada({ tokensPonderados: 50, costCents: 0 })).toBe(50);
  });

  it("o custo conta inteiro mesmo em propósito de peso 0 (o embedding já chega com ponderado 0)", () => {
    expect(debitoDaChamada({ tokensPonderados: 0, costCents: 2 })).toBe(20_000);
    // 1 milhão de tokens de embedding a US$ 0,02 por milhão = 2 centavos = 20.000 tokens.
    expect(debitoDaChamada({ tokensPonderados: 0, costCents: 0.000002 })).toBe(1);
  });

  it("o banco não aplica o peso à parte do custo (última definição, migration e baseline)", () => {
    for (const arquivo of ["supabase/migrations/20261209200100_1251_peso_nao_desconta_o_custo.sql", "supabase/baseline.sql"]) {
      const s = readFileSync(path.join(RAIZ, arquivo), "utf8");
      const i = s.lastIndexOf("create or replace function public.fn_billing_debito_da_chamada(");
      expect(i, arquivo).toBeGreaterThan(-1);
      const corpo = s.slice(s.indexOf("as $$", i), s.indexOf("$$;", i));
      expect(corpo, arquivo).not.toContain("p_peso_proposito");
    }
  });

  it("prova: 3.000.000 de tokens debitados nunca custam mais que US$ 3, para qualquer mistura de modelos", () => {
    // Uma rajada com todos os 14 modelos, em três formatos de turno, até passar de 3 milhões de tokens.
    const formatos: TokenUsage[] = [
      TURNO,
      { inputTokens: 800, outputTokens: 1_200, cacheReadTokens: 0, cacheWriteTokens: 0 },
      { inputTokens: 40_000, outputTokens: 50, cacheReadTokens: 38_000, cacheWriteTokens: 0 },
    ];
    let debitado = 0;
    let custoUsd = 0;
    while (debitado < 3_000_000) {
      for (const id of IDS_COM_FAIXA) {
        for (const u of formatos) {
          const custo = costCents(id, u)!;
          debitado += debitoDaChamada({ tokensPonderados: ponderados(u), costCents: custo });
          custoUsd += custo / 100;
        }
      }
    }
    expect(custoUsd).toBeLessThanOrEqual(debitado / TOKENS_DA_FRANQUIA_POR_USD);
    expect((custoUsd / debitado) * 3_000_000).toBeLessThanOrEqual(3);
  });
});

describe("custo conservador da chamada sem preço", () => {
  it("usa o modelo mais caro da lista liberada unida aos 14, componente a componente", () => {
    const p = precoDoMaisCaroDaLista(["openai/gpt-6-luna", "anthropic/claude-opus-5.5"]);
    // Entrada e saída do Opus 5.5; leitura de cache do GLM 5.4 (0,26), a maior dos 14.
    expect(p).toEqual({ input: 4, output: 20, cacheRead: 0.26 });
    // 1.000 de entrada sem cache e 1.000 de saída no preço do Opus: (4 + 20) / 1000 dólares = 2,4 centavos.
    const u: TokenUsage = { inputTokens: 1_000, outputTokens: 1_000, cacheReadTokens: 0, cacheWriteTokens: 0 };
    expect(custoConservadorCents(u, ["openai/gpt-6-luna", "anthropic/claude-opus-5.5"])).toBeCloseTo(2.4, 9);
  });

  it("lista só com o Luna: vale o teto dos 14 (o Opus), nunca o preço do Luna", () => {
    expect(precoDoMaisCaroDaLista(["openai/gpt-6-luna"])).toEqual({ input: 4, output: 20, cacheRead: 0.26 });
  });

  it("modelo liberado mais caro que os 14 sobe o teto", () => {
    // gpt-5.5-pro: 30 / 180 / 30 por milhão, acima de qualquer um dos 14.
    expect(precoDoMaisCaroDaLista(["openai/gpt-6-luna", "openai/gpt-5.5-pro"])).toEqual({ input: 30, output: 180, cacheRead: 30 });
  });

  it("lista `*` ou sem nenhum preço conhecido: vale o mais caro dos 14", () => {
    // Entrada e saída do Opus 5.5; leitura de cache do GLM 5.4 (0,26), a maior dos 14.
    expect(precoDoMaisCaroDaLista(["*"])).toEqual({ input: 4, output: 20, cacheRead: 0.26 });
    expect(precoDoMaisCaroDaLista(["fabricante/sem-preco"])).toEqual({ input: 4, output: 20, cacheRead: 0.26 });
  });
});
