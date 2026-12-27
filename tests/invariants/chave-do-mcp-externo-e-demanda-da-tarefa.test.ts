/**
 * 1317 — a chave cifrada do servidor MCP externo fica no servidor.
 * 1318 — a demanda ligada a uma tarefa é da própria empresa.
 *
 * Duas organizações; a sessão é a de cada papel da organização A.
 */
import { beforeAll, describe, expect, it } from "vitest";

import { countAs, sql } from "./gov-helpers";

const id = (n: number) => `13170000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const ORG_A = id(1);
const ORG_B = id(2);
const PESSOAS = { viewer: id(11), agent: id(12), manager: id(13), admin: id(14) };
const DEMANDA = { a: id(31), a2: id(32), b: id(33) };
const TAREFA = id(41);

/** Roda como a pessoa; devolve o texto do erro, ou null se passou. */
function erroComo(quem: string, comando: string): string | null {
  try {
    sql(`set role authenticated;
      select set_config('request.jwt.claims', '{"sub":"${quem}"}', false);
      ${comando}`);
    return null;
  } catch (e) {
    return (e as { stderr?: string }).stderr ?? String(e);
  }
}

beforeAll(() => {
  sql(`
    insert into auth.users (id, email) values
      ${Object.entries(PESSOAS).map(([papel, quem]) => `('${quem}', '${papel}-1317@invariant.test')`).join(", ")};
    insert into public.organizations (id, slug, legal_name, display_name) values
      ('${ORG_A}', 'a-1317', 'A 1317', 'A 1317'), ('${ORG_B}', 'b-1317', 'B 1317', 'B 1317');
    insert into public.user_organizations (user_id, organization_id, role, accepted_at) values
      ${Object.entries(PESSOAS).map(([papel, quem]) => `('${quem}', '${ORG_A}', '${papel}', now())`).join(", ")};
    insert into public.contacts (id, organization_id, display_name) values
      ('${id(21)}', '${ORG_A}', 'Contato A'), ('${id(22)}', '${ORG_B}', 'Contato B'), ('${id(23)}', '${ORG_A}', 'Contato A2');
    insert into public.demandas (id, organization_id, contact_id, origem, estado, assunto) values
      ('${DEMANDA.a}', '${ORG_A}', '${id(21)}', 'handoff', 'em_atendimento', 'A'),
      ('${DEMANDA.a2}', '${ORG_A}', '${id(23)}', 'handoff', 'em_atendimento', 'A2'),
      ('${DEMANDA.b}', '${ORG_B}', '${id(22)}', 'handoff', 'em_atendimento', 'B');
    insert into public.crm_tasks (id, organization_id, title) values ('${TAREFA}', '${ORG_A}', 'Tarefa');
  `);
});

describe("1317: a chave do servidor MCP externo", () => {
  it.each(Object.entries(PESSOAS))("%s não lê a chave cifrada e lê o resto da empresa", (_papel, quem) => {
    for (const coluna of ["mcp_externo_chave_encrypted", "mcp_externo_chave_iv", "mcp_externo_chave_tag"]) {
      expect(erroComo(quem, `select ${coluna} from public.organizations where id = '${ORG_A}';`), coluna).toMatch(
        /permission denied/,
      );
    }
    expect(countAs(quem, `select count(*) from public.organizations where id = '${ORG_A}' and settings is not null;`)).toBe(1);
    expect(countAs(quem, `select count(*) from public.organizations where id = '${ORG_B}';`)).toBe(0);
  });

  it("toda outra coluna continua legível, e o servidor lê a chave", () => {
    const fechadas = (papel: string) =>
      sql(`select string_agg(attname, ',' order by attname) from pg_attribute
            where attrelid = 'public.organizations'::regclass and attnum > 0 and not attisdropped
              and not has_column_privilege('${papel}', attrelid, attnum, 'select');`);
    expect(fechadas("authenticated")).toBe("mcp_externo_chave_encrypted,mcp_externo_chave_iv,mcp_externo_chave_tag");
    expect(fechadas("service_role")).toBe("");
  });
});

describe("1318: a demanda da tarefa", () => {
  const liga = (demanda: string) => `update public.crm_tasks set demanda_id = '${demanda}' where id = '${TAREFA}';`;
  const cria = (demanda: string) =>
    `insert into public.crm_tasks (organization_id, title, demanda_id) values ('${ORG_A}', 'Nova', '${demanda}');`;

  it("a de outra empresa é recusada, pela sessão e pelo servidor", () => {
    for (const comando of [liga(DEMANDA.b), cria(DEMANDA.b)]) {
      expect(erroComo(PESSOAS.agent, comando)).toMatch(/Registro vinculado não encontrado/);
      expect(() => sql(`set role service_role; ${comando}`)).toThrow(/Registro vinculado não encontrado/);
    }
    expect(sql(`select count(*) from public.crm_tasks where demanda_id = '${DEMANDA.b}';`)).toBe("0");
  });

  it("a da própria empresa é aceita", () => {
    expect(erroComo(PESSOAS.agent, liga(DEMANDA.a))).toBeNull();
    expect(erroComo(PESSOAS.agent, cria(DEMANDA.a2))).toBeNull();
    expect(sql(`select count(*) from public.crm_tasks where organization_id = '${ORG_A}' and demanda_id is not null;`)).toBe("2");
  });
});
