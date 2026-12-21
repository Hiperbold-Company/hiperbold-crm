/**
 * `automacao_avisos_enviados` (1271, D-261) É SERVER-SIDE ONLY.
 *
 * Impressões (sha256) dos avisos da ação "Avisar atendente no WhatsApp", para a
 * ingestão não gravar o aviso no chat. Só o servidor (service role) grava (a
 * ação) e lê (a ingestão), filtrando `organization_id` à mão. Mesmo desenho
 * deny-all de `meta-social-envios-server-side.test.ts`.
 */
import { describe, expect, it } from "vitest";

import { motivoDoErro, sql } from "./psql-transporte";

const TABELA = "automacao_avisos_enviados";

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

describe("o PostgREST não serve automacao_avisos_enviados", () => {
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
      const erro = erroSob(papel, `select impressao from public.${TABELA}`);
      expect(erro, `${papel} leu a tabela`).not.toBeNull();
      expect(erro).toContain("permission denied");
    }
  });

  it("RLS ligada e nenhuma policy", () => {
    expect(sql(`select relrowsecurity from pg_class where oid = 'public.${TABELA}'::regclass;`).trim()).toBe("t");
    expect(sql(`select count(*) from pg_policies where schemaname='public' and tablename='${TABELA}';`).trim()).toBe("0");
  });

  it("chave primária (organization_id, impressao): é a pergunta exata da ingestão", () => {
    const cols = sql(`
      select string_agg(a.attname, ',' order by array_position(c.conkey, a.attnum))
        from pg_constraint c
        join pg_attribute a on a.attrelid = c.conrelid and a.attnum = any (c.conkey)
       where c.conrelid = 'public.${TABELA}'::regclass and c.contype = 'p';
    `).trim();
    expect(cols).toBe("organization_id,impressao");
  });
});
