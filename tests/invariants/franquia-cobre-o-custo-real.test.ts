import { describe, expect, it } from "vitest";

import { motivoDoErro, sql } from "./psql-transporte";

/**
 * A FRANQUIA DE TOKENS COBRE O CUSTO REAL (migration 1245).
 *
 * Decisão do dono (09/12/2026): na chave da instalação, o débito de cada chamada é o MAIOR entre os
 * tokens ponderados de sempre e o custo real a 1.000.000 de tokens por US$ 1 (ceil(cost_cents ×
 * 10.000)). Sem custo real, o estimado (`custo_estimado_cents`, o modelo mais caro da lista).
 *
 * Os casos leem o livro-caixa (o que o extrato soma), nunca a função por dentro:
 *  1. modelo barato (custo abaixo de US$ 1 por milhão): debita os tokens ponderados;
 *  2. modelo caro: debita o custo × 1.000.000; fração de token arredonda para cima;
 *  3. sem custo real, vale o estimado; com os dois, vale o real;
 *  4. a credencial da própria organização não debita;
 *  5. chamada anterior a `debito_pelo_custo_desde` debita só os ponderados;
 *  6. 3 milhões de tokens debitados nunca custam mais que US$ 3 (soma de uma rajada mista);
 *  7. o conferidor acha a chamada de ponderado zero com custo e a debita pela mesma régua;
 *  8. as funções de ponderado antigas respondem igual; anon/authenticated não executam as novas.
 *  3b. (1251) o peso do propósito não desconta o custo: o embedding (peso 0) debita pelo custo.
 */

const ORG = "12450000-0000-4000-8000-000000000011";
const ORG_CREDENCIAL = "12450000-0000-4000-8000-000000000012";
const ORG_ANTIGA = "12450000-0000-4000-8000-000000000013";
const ORG_RAJADA = "12450000-0000-4000-8000-000000000014";
const ORG_PENDENTE = "12450000-0000-4000-8000-000000000015";

const MARCA = "SONDA|";

function comoServico(corpo: string): string[] {
  return sql(corpo)
    .split("\n")
    .filter((l) => l.startsWith(MARCA))
    .map((l) => l.slice(MARCA.length));
}

function criarOrgSql(id: string, slug: string): string {
  return `insert into public.organizations (id, slug, legal_name, display_name)
    values ('${id}', '${slug}', '${slug} LTDA', '${slug}')
    on conflict (id) do nothing;
    select public.fn_billing_ajustar_limites('${id}'::uuid, '{"tokens_ia_mes": 100000000}'::jsonb, null, null);`;
}

/** Resposta de agente: `saida` tokens de saída (ponderado = saida), custo real e estimado opcionais. */
function chamada(
  org: string,
  model: string,
  saida: number,
  custo: number | null,
  opts: { estimado?: number; origem?: string } = {},
): string {
  const c = custo === null ? "null" : String(custo);
  const e = opts.estimado === undefined ? "null" : String(opts.estimado);
  return `insert into public.llm_calls
    (organization_id, purpose, provider, model, input_tokens, output_tokens, cache_read_tokens, cost_cents, custo_estimado_cents, origem_da_chave, status)
    values ('${org}', 'agent_turn', 'openrouter', '${model}', 0, ${saida}, 0, ${c}, ${e}, '${opts.origem ?? "chave_da_instalacao"}', 'ok');`;
}

function debito(org: string, model: string): number {
  return Number(
    comoServico(
      `select 'SONDA|' || coalesce(-sum(l.tokens), 0) from public.billing_token_ledger l
        join public.llm_calls c on c.id = l.llm_call_id and c.organization_id = l.organization_id
        where c.organization_id = '${org}' and c.model = '${model}' and l.chave like 'consumo:%';`,
    )[0],
  );
}

describe("1 a 3. O débito é o maior entre os tokens ponderados e o custo em tokens", () => {
  it("modelo barato: 1.000 tokens a 0,05 centavo (= 500 em custo) debitam os 1.000 ponderados", () => {
    comoServico(`${criarOrgSql(ORG, "franquia-custo")} ${chamada(ORG, "barato", 1000, 0.05)}`);
    expect(debito(ORG, "barato")).toBe(1000);
  });

  it("modelo caro: 1.000 tokens a 2 centavos debitam 20.000 (custo × 1.000.000 por dólar)", () => {
    comoServico(chamada(ORG, "caro", 1000, 2));
    expect(debito(ORG, "caro")).toBe(20000);
  });

  it("fração de token arredonda para cima: 0,00011 centavo = 1,1 token vira 2", () => {
    comoServico(chamada(ORG, "fracao", 1, 0.00011));
    expect(debito(ORG, "fracao")).toBe(2);
  });

  it("sem custo real vale o estimado; com os dois, vale o real", () => {
    comoServico(`${chamada(ORG, "so-estimado", 10, null, { estimado: 3 })} ${chamada(ORG, "real-e-estimado", 10, 0.01, { estimado: 5 })}`);
    expect(debito(ORG, "so-estimado")).toBe(30000);
    expect(debito(ORG, "real-e-estimado")).toBe(100);
  });
});

describe("3b. O peso do propósito não desconta o custo (migration 1251)", () => {
  it("embedding (peso 0 por padrão) com custo real debita pelo custo", () => {
    comoServico(`insert into public.llm_calls
      (organization_id, purpose, provider, model, input_tokens, output_tokens, cache_read_tokens, cost_cents, origem_da_chave, status)
      values ('${ORG}', 'embedding_indexar', 'openai', 'emb-com-custo', 1000000, 0, 0, 2, 'chave_da_instalacao', 'ok');`);
    expect(debito(ORG, "emb-com-custo")).toBe(20000);
  });
});

describe("4. A credencial da própria organização não debita, mesmo num modelo caro", () => {
  it("nenhuma linha de consumo nasce", () => {
    comoServico(`${criarOrgSql(ORG_CREDENCIAL, "franquia-credencial")}
      ${chamada(ORG_CREDENCIAL, "caro", 1000, 50, { origem: "credencial_da_organizacao" })}`);
    expect(
      comoServico(
        `select 'SONDA|' || count(*) from public.billing_token_ledger where organization_id = '${ORG_CREDENCIAL}' and chave like 'consumo:%';`,
      ),
    ).toEqual(["0"]);
  });
});

describe("5. Chamada anterior à regra debita só os ponderados", () => {
  it("com debito_pelo_custo_desde no futuro, a chamada cara debita 1.000 (tudo desfeito no fim)", () => {
    const linhas = comoServico(`
      ${criarOrgSql(ORG_ANTIGA, "franquia-antiga")}
      begin;
      update public.billing_settings set debito_pelo_custo_desde = now() + interval '1 day' where id = 1;
      ${chamada(ORG_ANTIGA, "caro", 1000, 2)}
      select 'SONDA|' || coalesce(-sum(tokens), 0) from public.billing_token_ledger
        where organization_id = '${ORG_ANTIGA}' and chave like 'consumo:%';
      rollback;
    `);
    expect(linhas).toEqual(["1000"]);
  });
});

describe("6. 3 milhões de tokens debitados nunca custam mais que US$ 3", () => {
  it("numa rajada mista (barato, caro, estimado), custo em dólar ≤ tokens debitados / 1.000.000", () => {
    comoServico(`
      ${criarOrgSql(ORG_RAJADA, "franquia-rajada")}
      ${chamada(ORG_RAJADA, "r-barato", 2000, 0.07)}
      ${chamada(ORG_RAJADA, "r-caro", 1500, 4.5)}
      ${chamada(ORG_RAJADA, "r-caro-2", 300, 0.9)}
      ${chamada(ORG_RAJADA, "r-estimado", 100, null, { estimado: 1.25 })}
    `);
    const [debitado, custoUsd] = comoServico(`
      select 'SONDA|' || coalesce(-sum(tokens), 0) from public.billing_token_ledger
        where organization_id = '${ORG_RAJADA}' and chave like 'consumo:%';
      select 'SONDA|' || sum(coalesce(cost_cents, custo_estimado_cents)) / 100 from public.llm_calls
        where organization_id = '${ORG_RAJADA}';
    `).map(Number);
    expect(debitado).toBeGreaterThan(0);
    expect(custoUsd!).toBeLessThanOrEqual(debitado! / 1_000_000);
    // Na proporção da franquia: 3.000.000 de tokens cobrem no máximo US$ 3.
    expect((custoUsd! / debitado!) * 3_000_000).toBeLessThanOrEqual(3);
  });
});

describe("7. O conferidor acha a chamada de ponderado zero com custo real", () => {
  it("aparece em fn_billing_debitos_pendentes e é debitada pelo custo", () => {
    comoServico(`
      ${criarOrgSql(ORG_PENDENTE, "franquia-pendente")}
      set session_replication_role = replica;
      ${chamada(ORG_PENDENTE, "p-sem-tokens", 0, 1)}
    `);
    expect(
      comoServico(
        `select 'SONDA|' || count(*) from public.fn_billing_debitos_pendentes('${ORG_PENDENTE}'::uuid) p
          join public.llm_calls c on c.id = p where c.model = 'p-sem-tokens';`,
      ),
    ).toEqual(["1"]);
    comoServico(
      `select 'SONDA|' || public.fn_billing_debitar_chamada(p) from public.fn_billing_debitos_pendentes('${ORG_PENDENTE}'::uuid) p;`,
    );
    expect(debito(ORG_PENDENTE, "p-sem-tokens")).toBe(10000);
  });
});

describe("8. Funções antigas intactas; as novas fora de anon e authenticated", () => {
  it("fn_billing_tokens_ponderados (5 argumentos) e fn_billing_ponderado_da_chamada (8) respondem igual", () => {
    expect(
      comoServico(`
        select 'SONDA|' || public.fn_billing_tokens_ponderados(0, 100, 0, 10, 100);
        select 'SONDA|' || public.fn_billing_ponderado_da_chamada('agent_turn', 'ok', null, 0, 100, 0, 10, 100);
        select 'SONDA|' || public.fn_billing_tokens_da_franquia_por_usd();
        select 'SONDA|' || public.fn_billing_debito_da_chamada(100, 2);
        select 'SONDA|' || public.fn_billing_debito_da_chamada(100, 2, 0);
      `),
      // 1251: o peso do propósito não desconta o custo — peso 0 ainda debita os 20.000.
    ).toEqual(["100", "100", "1000000", "20000", "20000"]);
  });

  it.each([
    ["anon", "fn_billing_debito_da_chamada(1, 1)"],
    ["authenticated", "fn_billing_debito_da_chamada(1, 1)"],
    ["anon", "fn_billing_tokens_da_franquia_por_usd()"],
    ["authenticated", "fn_billing_tokens_da_franquia_por_usd()"],
  ])("%s não executa %s", (papel, chamadaSql) => {
    let erro: string | null = null;
    try {
      sql(`set role ${papel}; select public.${chamadaSql};`);
    } catch (err) {
      erro = motivoDoErro(err);
    }
    expect(erro).toContain("permission denied");
  });
});

describe("9. authenticated não lê o custo em dólar pela REST (migration 1250)", () => {
  function tentar(corpo: string): string | null {
    try {
      sql(`set role authenticated; ${corpo}`);
      return null;
    } catch (err) {
      return motivoDoErro(err);
    }
  }

  it.each([
    "select cost_cents from public.llm_calls limit 1;",
    "select custo_estimado_cents from public.llm_calls limit 1;",
    "select * from public.llm_calls limit 1;",
    "select cost_cents_conhecido from public.billing_token_consumo_diario limit 1;",
  ])("recusa: %s", (consulta) => {
    expect(tentar(consulta)).toContain("permission denied");
  });

  it("as outras colunas seguem legíveis (a RLS segue decidindo as linhas)", () => {
    expect(tentar("select id, purpose, model, input_tokens, output_tokens, latency_ms, created_at from public.llm_calls limit 1;")).toBeNull();
    expect(tentar("select organization_id, dia, tokens_ponderados from public.billing_token_consumo_diario limit 1;")).toBeNull();
  });
});
