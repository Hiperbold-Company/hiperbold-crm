import { describe, expect, it } from "vitest";

import { sql } from "./gov-helpers";

/**
 * EXCLUIR UM NEGÓCIO NÃO VARRE TABELA NENHUMA (MIGRATION 1265).
 *
 * Apagar uma linha de `crm_leads` faz o Postgres rodar, para cada chave
 * estrangeira que aponta para ela, a consulta `... where <coluna> = $1` na
 * tabela que aponta — para apagar em cascata, anular ou recusar. E cada linha
 * apagada EM CASCATA faz o mesmo com as chaves que apontam para a tabela dela
 * (as atividades do negócio procuram em `messages.activity_id`, uma vez por
 * atividade). Sem índice que comece pela coluna, cada procura é uma varredura
 * da tabela inteira; em produção, com 1,15 milhão de atividades, só a primeira
 * levava 1,3 s, e o DELETE estourava o `statement_timeout` de 8 s do papel
 * `authenticated`, que é quem a rota usa.
 *
 * A régua não é uma lista: ela anda o grafo a partir de `crm_leads` pelo
 * catálogo (cascata leva adiante; anular e recusar param ali), então chave nova
 * sem índice que entrar no caminho reprova aqui, sem ninguém lembrar de
 * acrescentá-la. E não basta existir índice: cada consulta é PLANEJADA na
 * forma exata que o Postgres usa (plano genérico, parâmetro `$1`, sem
 * `organization_id`) com `enable_seqscan = off` — índice parcial cujo
 * predicado a consulta não implica, ou índice que começa por outra coluna,
 * aparece como varredura e reprova.
 */

interface Chave {
  tabela: string;
  constraint: string;
  colunas: string[];
}

function chavesDoCaminho(): Chave[] {
  const saida = sql(`
    with recursive apagadas(rel) as (
      select 'public.crm_leads'::regclass::oid
      union
      select c.conrelid from pg_constraint c join apagadas a on c.confrelid = a.rel
       where c.contype = 'f' and c.confdeltype = 'c'
    )
    select format('%s|%s|%s', c.conrelid::regclass, c.conname,
             (select string_agg(quote_ident(a.attname), ',' order by k.ord)
                from unnest(c.conkey) with ordinality k(att, ord)
                join pg_attribute a on a.attrelid = c.conrelid and a.attnum = k.att))
      from pg_constraint c
     where c.contype = 'f' and c.confrelid in (select rel from apagadas)
     order by 1;`);
  return saida
    .split("\n")
    .filter(Boolean)
    .map((linha) => {
      const [tabela, constraint, colunas] = linha.split("|");
      return { tabela: tabela!, constraint: constraint!, colunas: colunas!.split(",") };
    });
}

/** O plano genérico da consulta que a chave estrangeira roda, com varredura sequencial desligada. */
function planoDaConsultaDaChave(chave: Chave): string {
  // Mesma forma da consulta do Postgres: `$n operator(pg_catalog.=) coluna`,
  // com o tipo da própria coluna, para o operador ser o da chave.
  const ondeTipado = chave.colunas
    .map((c, i) => `$${i + 1} operator(pg_catalog.=) ${c}`)
    .join(" and ");
  const tiposDasColunas = sql(
    `select string_agg(format_type(a.atttypid, a.atttypmod), ',' order by k.ord)
       from pg_constraint c
       cross join lateral unnest(c.conkey) with ordinality k(att, ord)
       join pg_attribute a on a.attrelid = c.conrelid and a.attnum = k.att
      where c.conname = '${chave.constraint}' and c.conrelid = '${chave.tabela}'::regclass;`,
  );
  return sql(`
    begin;
    set local enable_seqscan = off;
    set local plan_cache_mode = force_generic_plan;
    prepare consulta_da_chave(${tiposDasColunas}) as
      select 1 from only ${chave.tabela} x where ${ondeTipado} for key share of x;
    explain (costs off) execute consulta_da_chave(${chave.colunas.map(() => "null").join(", ")});
    rollback;`);
}

describe("migration 1265: a exclusão de um negócio tem índice em toda chave do caminho", () => {
  it("o caminho inclui as chaves que motivaram a correção (o grafo não veio vazio)", () => {
    const chaves = chavesDoCaminho();
    const nomes = chaves.map((c) => c.constraint);
    expect(nomes).toContain("crm_lead_activities_lead_id_fkey");
    expect(nomes).toContain("messages_activity_id_fkey");
    expect(chaves.length).toBeGreaterThanOrEqual(15);
  });

  it("toda consulta de chave do caminho usa índice, nenhuma varre a tabela", () => {
    const varrem = chavesDoCaminho()
      .map((chave) => ({ chave, plano: planoDaConsultaDaChave(chave) }))
      .filter(({ plano }) => /Seq Scan/.test(plano) || !/Index|Bitmap/.test(plano))
      .map(({ chave, plano }) => `${chave.tabela}.${chave.colunas.join(",")} (${chave.constraint}):\n${plano}`);
    expect(varrem, varrem.join("\n\n")).toEqual([]);
  });
});
