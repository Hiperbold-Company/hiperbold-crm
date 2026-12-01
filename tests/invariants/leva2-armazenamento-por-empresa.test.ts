/**
 * Migração 1034: fn_armazenamento_por_empresa (tela Uso da Plataforma). Provado no Postgres real:
 *   1. a função existe, é security definer com search_path fixo e só service_role executa
 *      (nem public, nem anon, nem authenticated);
 *   2. soma metadata->>'size' pelo 1º segmento do caminho, em qualquer bucket;
 *   3. caminho fora do padrão (não-uuid, ou uuid de organização inexistente) vai para a linha
 *      organization_id = null ("sem empresa"), e objeto sem tamanho conta 0;
 *   4. com `storage.objects` ausente a função devolve vazio, sem erro (banco sem Supabase).
 *
 * Roda via `pnpm test:db tests/invariants/leva2-armazenamento-por-empresa.test.ts`.
 */
import { describe, expect, it } from "vitest";

import { sql } from "./psql-transporte";

const ORG_A = "1034a000-0000-4000-8000-000000000001";
const ORG_B = "1034a000-0000-4000-8000-000000000002";
const ORG_FANTASMA = "1034a000-0000-4000-8000-0000000000ff";
const MARCA = "i1034/";

const linha = (bucket: string, nome: string, tamanho: number | null) =>
  `insert into storage.objects (bucket_id, name, metadata) values ('${bucket}', '${nome}', ${
    tamanho === null ? "null" : `'{"size": ${tamanho}}'::jsonb`
  });`;

const soma = (org: string | null) =>
  sql(
    `select coalesce(sum(bytes), 0) from public.fn_armazenamento_por_empresa() where organization_id ${
      org ? `= '${org}'::uuid` : "is null"
    };`,
  );

describe("1034: permissões e forma", () => {
  it("existe, é security definer com search_path fixo", () => {
    expect(
      sql(`select prosecdef::text || '|' || array_to_string(proconfig, ',')
             from pg_proc where oid = 'public.fn_armazenamento_por_empresa()'::regprocedure;`),
    ).toBe("true|search_path=public, pg_temp");
  });

  it("só service_role executa", () => {
    const quem = (papel: string) =>
      sql(`select has_function_privilege('${papel}', 'public.fn_armazenamento_por_empresa()', 'execute');`);
    expect(quem("service_role")).toBe("t");
    expect(quem("anon")).toBe("f");
    expect(quem("authenticated")).toBe("f");
    expect(sql(`select has_function_privilege('public', 'public.fn_armazenamento_por_empresa()', 'execute');`)).toBe("f");
  });
});

describe("1034: a soma por empresa", () => {
  it("soma por organização, em buckets diferentes, e manda o resto para 'sem empresa'", () => {
    sql(`
      insert into public.organizations (id, slug, legal_name, display_name) values
        ('${ORG_A}', 'i1034-a', 'i1034 A', 'i1034 A'),
        ('${ORG_B}', 'i1034-b', 'i1034 B', 'i1034 B')
      on conflict (id) do nothing;
      delete from storage.objects where name like '${ORG_A}/%' or name like '${ORG_B}/%' or name like '${ORG_FANTASMA}/%' or name like '${MARCA}%';
      ${linha("whatsapp-media", `${ORG_A}/conv/a.jpg`, 1000)}
      ${linha("brand-logos", `${ORG_A}/logo.png`, 500)}
      ${linha("propostas", `${ORG_B}/p.pdf`, 2000)}
      ${linha("whatsapp-media", `${ORG_A}/sem-tamanho.bin`, null)}
      ${linha("whatsapp-media", `${ORG_FANTASMA}/x.bin`, 300)}
      ${linha("whatsapp-media", `${MARCA}fora-do-padrao.bin`, 70)}
    `);
    expect(soma(ORG_A)).toBe("1500");
    expect(soma(ORG_B)).toBe("2000");
  });

  it("'sem empresa' inclui o uuid de organização inexistente e o caminho fora do padrão", () => {
    // 300 (uuid sem organização) + 70 (não-uuid); o resto do banco de teste só soma mais
    expect(Number(soma(null))).toBeGreaterThanOrEqual(370);
  });

  it("limpa o que criou", () => {
    sql(`
      delete from storage.objects where name like '${ORG_A}/%' or name like '${ORG_B}/%' or name like '${ORG_FANTASMA}/%' or name like '${MARCA}%';
      delete from public.organizations where id in ('${ORG_A}', '${ORG_B}');
    `);
    expect(sql(`select count(*) from public.organizations where id in ('${ORG_A}', '${ORG_B}');`)).toBe("0");
  });
});

describe("1034: sem storage.objects a função devolve vazio", () => {
  it("renomear a tabela dentro de uma transação desfeita não quebra a função", () => {
    expect(
      sql(`
        begin;
        alter table storage.objects rename to objects_ausente;
        select count(*) from public.fn_armazenamento_por_empresa();
        rollback;
      `),
    ).toMatch(/(^|\n)0(\n|$)/);
    // a tabela voltou ao lugar
    expect(sql(`select to_regclass('storage.objects') is not null;`)).toBe("t");
  });
});
