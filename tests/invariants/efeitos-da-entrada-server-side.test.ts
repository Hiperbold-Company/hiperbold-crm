/**
 * `efeitos_da_entrada` (1273) É SERVER-SIDE ONLY.
 *
 * A marca dos efeitos de uma mensagem recebida. Só o servidor (service role) grava e lê,
 * filtrando `organization_id` à mão. Mesmo desenho deny-all da 1271.
 */
import { describe, expect, it } from "vitest";

import { motivoDoErro, sql } from "./psql-transporte";

const TABELA = "efeitos_da_entrada";

function privilegiosDe(papel: string): string {
  return sql(`
    select coalesce(string_agg(distinct privilege_type, ',' order by privilege_type), 'NENHUM')
      from information_schema.role_table_grants
     where table_schema = 'public' and table_name = '${TABELA}' and grantee = '${papel}';
  `).trim();
}

function erroSob(papel: string, comando: string): string | null {
  try {
    sql(`set role ${papel};\n${comando};\nreset role;`);
    return null;
  } catch (err) {
    return motivoDoErro(err);
  }
}

describe("o PostgREST não serve efeitos_da_entrada", () => {
  it("a tabela existe no baseline (controle positivo)", () => {
    expect(
      sql(`select count(*) from information_schema.tables where table_schema='public' and table_name='${TABELA}';`).trim(),
    ).toBe("1");
  });

  it("anon e authenticated sem privilégio nenhum; service_role com o que usa", () => {
    expect(privilegiosDe("anon")).toBe("NENHUM");
    expect(privilegiosDe("authenticated")).toBe("NENHUM");
    const sr = privilegiosDe("service_role");
    for (const p of ["SELECT", "INSERT", "UPDATE", "DELETE"]) expect(sr).toContain(p);
  });

  it("anon e authenticated são BARRADOS ao ler (permission denied, não zero linhas)", () => {
    for (const papel of ["anon", "authenticated"]) {
      const erro = erroSob(papel, `select message_id from public.${TABELA}`);
      expect(erro, `${papel} leu a tabela`).not.toBeNull();
      expect(erro).toContain("permission denied");
    }
  });

  it("RLS ligada e nenhuma policy", () => {
    expect(sql(`select relrowsecurity from pg_class where oid = 'public.${TABELA}'::regclass;`).trim()).toBe("t");
    expect(sql(`select count(*) from pg_policies where schemaname='public' and tablename='${TABELA}';`).trim()).toBe("0");
  });

  it("uma marca por mensagem: a segunda reivindicação bate na chave primária", () => {
    const cols = sql(`
      select string_agg(a.attname, ',')
        from pg_constraint c
        join pg_attribute a on a.attrelid = c.conrelid and a.attnum = any (c.conkey)
       where c.conrelid = 'public.${TABELA}'::regclass and c.contype = 'p';
    `).trim();
    expect(cols).toBe("message_id");
  });

  it("apagar a mensagem ou a organização apaga a marca", () => {
    const regras = sql(`
      select string_agg(confrelid::regclass::text || ':' || confdeltype::text, ',' order by confrelid::regclass::text)
        from pg_constraint where conrelid = 'public.${TABELA}'::regclass and contype = 'f';
    `).trim();
    expect(regras).toBe("messages:c,organizations:c");
  });
});
