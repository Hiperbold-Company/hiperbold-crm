/**
 * LINK DE PAGAMENTO (migration 1266), medido no banco que o baseline instala:
 *   · `billing_links_de_pagamento` é deny-all: RLS ligada, nenhuma policy; admin de OUTRA organização
 *     (JWT real) não lê o hash da vizinha, e nem o admin da própria organização lê; anon sem privilégio;
 *     service_role só SELECT;
 *   · as duas funções não são alcançáveis por anon/authenticated;
 *   · gerar revoga o vivo anterior na mesma transação (um vivo por empresa), revogar marca e devolve a
 *     contagem; hash fora do formato e ator nulo são recusados.
 */
import { readFileSync } from "node:fs";

import { beforeAll, describe, expect, it } from "vitest";

import { lastLine, sql } from "./gov-helpers";

const ORG_A = "eeeeeeee-1266-4000-8000-00000000000a";
const ORG_B = "eeeeeeee-1266-4000-8000-00000000000b";
const ADMIN_A = "eeeeeeee-1266-4000-8000-000000000001";
const ADMIN_B = "eeeeeeee-1266-4000-8000-000000000002";
const DONO = "eeeeeeee-1266-4000-8000-0000000000d0";
const HASH_1 = "a".repeat(64);
const HASH_2 = "b".repeat(64);
const HASH_B = "c".repeat(64);

function comoUsuario(userId: string, comando: string): string {
  try {
    return lastLine(
      sql(`
        set role authenticated;
        select set_config('request.jwt.claims', '{"sub":"${userId}","role":"authenticated"}', false);
        ${comando};
      `),
    );
  } catch (err) {
    return String((err as { stderr?: string }).stderr ?? err);
  }
}

function erroDe(comando: string): string {
  try {
    sql(comando);
    return "ok";
  } catch (err) {
    return String((err as { stderr?: string }).stderr ?? err);
  }
}

const vivos = (org: string) =>
  sql(`select coalesce(string_agg(token_hash, ',' order by created_at), '') from public.billing_links_de_pagamento where organization_id = '${org}' and revogado_em is null;`);

beforeAll(() => {
  sql(`
    delete from public.billing_links_de_pagamento where organization_id in ('${ORG_A}', '${ORG_B}');
    insert into auth.users (id, email) values
      ('${ADMIN_A}', 'link-a@invariant.test'), ('${ADMIN_B}', 'link-b@invariant.test')
      on conflict (id) do nothing;
    insert into public.organizations (id, slug, legal_name, display_name, country) values
      ('${ORG_A}', 'link-inv-a', 'Link A', 'Link A', 'US'), ('${ORG_B}', 'link-inv-b', 'Link B', 'Link B', 'US')
      on conflict (id) do nothing;
    insert into public.user_organizations (user_id, organization_id, role, accepted_at) values
      ('${ADMIN_A}', '${ORG_A}', 'admin', now()), ('${ADMIN_B}', '${ORG_B}', 'admin', now())
      on conflict do nothing;
    select * from public.fn_billing_link_de_pagamento_gerar('${ORG_A}', '${HASH_1}', '${DONO}');
    select * from public.fn_billing_link_de_pagamento_gerar('${ORG_B}', '${HASH_B}', '${DONO}');
  `);
});

describe("1266: billing_links_de_pagamento é deny-all", () => {
  it("RLS ligada e nenhuma policy", () => {
    expect(sql(`select relrowsecurity from pg_class where oid = 'public.billing_links_de_pagamento'::regclass;`)).toBe("t");
    expect(sql(`select count(*) from pg_policies where schemaname = 'public' and tablename = 'billing_links_de_pagamento';`)).toBe("0");
  });

  it("admin da outra organização NÃO lê o hash da vizinha (nem o da própria): permission denied", () => {
    expect(comoUsuario(ADMIN_B, `select token_hash from public.billing_links_de_pagamento where organization_id = '${ORG_A}'`)).toMatch(/permission denied/);
    expect(comoUsuario(ADMIN_A, `select token_hash from public.billing_links_de_pagamento where organization_id = '${ORG_A}'`)).toMatch(/permission denied/);
    expect(comoUsuario(ADMIN_B, `select count(*) from public.billing_links_de_pagamento`)).toMatch(/permission denied/);
  });

  it("authenticated não escreve e anon não toca", () => {
    expect(
      comoUsuario(ADMIN_A, `insert into public.billing_links_de_pagamento (organization_id, token_hash, criado_por) values ('${ORG_A}', '${"d".repeat(64)}', '${ADMIN_A}')`),
    ).toMatch(/permission denied/);
    expect(comoUsuario(ADMIN_A, `update public.billing_links_de_pagamento set revogado_em = now()`)).toMatch(/permission denied/);
    expect(erroDe(`set role anon; select * from public.billing_links_de_pagamento;`)).toMatch(/permission denied/);
  });

  it("service_role só lê (a página resolve o hash); escrita só pelas funções", () => {
    const privs = sql(`
      select coalesce(string_agg(distinct privilege_type, ',' order by privilege_type), 'NENHUM')
        from information_schema.role_table_grants
       where table_schema = 'public' and table_name = 'billing_links_de_pagamento' and grantee = 'service_role';`);
    expect(privs).toContain("SELECT");
    for (const escrita of ["INSERT", "UPDATE", "DELETE", "TRUNCATE"]) expect(privs).not.toContain(escrita);
  });

  it.each([
    "fn_billing_link_de_pagamento_gerar(uuid, text, uuid, text)",
    "fn_billing_link_de_pagamento_revogar(uuid, uuid)",
    "fn_billing_link_de_pagamento_trocar_email(uuid, text)",
  ])(
    "%s fora de anon e authenticated; service_role executa",
    (assinatura) => {
      for (const papel of ["anon", "authenticated"]) {
        expect(sql(`select has_function_privilege('${papel}', 'public.${assinatura}', 'execute');`)).toBe("f");
      }
      expect(sql(`select has_function_privilege('service_role', 'public.${assinatura}', 'execute');`)).toBe("t");
    },
  );
});

describe("1266: gerar, gerar outro e revogar", () => {
  it("gerar outro revoga o anterior: um vivo por empresa, e a outra empresa não é tocada", () => {
    expect(vivos(ORG_A)).toBe(HASH_1);
    const linha = sql(`select revogados from public.fn_billing_link_de_pagamento_gerar('${ORG_A}', '${HASH_2}', '${DONO}');`);
    expect(linha).toBe("1");
    expect(vivos(ORG_A)).toBe(HASH_2);
    expect(sql(`select revogado_por from public.billing_links_de_pagamento where token_hash = '${HASH_1}';`)).toBe(DONO);
    expect(vivos(ORG_B)).toBe(HASH_B);
  });

  it("o índice único recusa dois vivos na mesma empresa mesmo por fora da função", () => {
    expect(
      erroDe(`insert into public.billing_links_de_pagamento (organization_id, token_hash, criado_por) values ('${ORG_A}', '${"e".repeat(64)}', '${DONO}');`),
    ).toMatch(/billing_links_de_pagamento_um_vivo_por_org/);
  });

  it("revogar marca o vivo e devolve 1; repetir devolve 0", () => {
    expect(sql(`select public.fn_billing_link_de_pagamento_revogar('${ORG_A}', '${DONO}');`)).toBe("1");
    expect(vivos(ORG_A)).toBe("");
    expect(sql(`select public.fn_billing_link_de_pagamento_revogar('${ORG_A}', '${DONO}');`)).toBe("0");
    expect(vivos(ORG_B)).toBe(HASH_B);
  });

  it("recusa hash fora do formato (texto puro do código), ator nulo e organização inexistente", () => {
    expect(erroDe(`select * from public.fn_billing_link_de_pagamento_gerar('${ORG_A}', 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA', '${DONO}');`)).toMatch(/billing_hash_invalido/);
    expect(erroDe(`select * from public.fn_billing_link_de_pagamento_gerar('${ORG_A}', '${"f".repeat(64)}', null);`)).toMatch(/billing_ator_obrigatorio/);
    expect(
      erroDe(`select * from public.fn_billing_link_de_pagamento_gerar('eeeeeeee-1266-4000-8000-0000000000ff', '${"f".repeat(64)}', '${DONO}');`),
    ).toMatch(/billing_organizacao_nao_encontrada/);
  });
});

describe("1319: e-mail de cobrança do link", () => {
  const H = (c: string) => c.repeat(64);
  const emailDoVivo = (org: string) =>
    sql(`select coalesce(email_cobranca, 'NULO') from public.billing_links_de_pagamento where organization_id = '${org}' and revogado_em is null;`);
  const emailDe = (hash: string) => sql(`select coalesce(email_cobranca, 'NULO') from public.billing_links_de_pagamento where token_hash = '${hash}';`);

  it("a assinatura de 3 argumentos não existe mais, e a chamada antiga (3 nomeados) segue valendo, sem e-mail", () => {
    expect(sql(`select count(*) from pg_proc where pronamespace = 'public'::regnamespace and proname = 'fn_billing_link_de_pagamento_gerar';`)).toBe("1");
    sql(`select * from public.fn_billing_link_de_pagamento_gerar(p_org => '${ORG_A}', p_hash => '${H("1")}', p_actor => '${DONO}');`);
    expect(emailDoVivo(ORG_A)).toBe("NULO");
  });

  it("gerar com e-mail grava normalizado; gerar outro apaga o e-mail do anterior", () => {
    sql(`select * from public.fn_billing_link_de_pagamento_gerar('${ORG_A}', '${H("2")}', '${DONO}', '  Financeiro@Cliente.com ');`);
    expect(emailDoVivo(ORG_A)).toBe("financeiro@cliente.com");
    sql(`select * from public.fn_billing_link_de_pagamento_gerar('${ORG_A}', '${H("3")}', '${DONO}', 'outro@cliente.com');`);
    expect(emailDe(H("2"))).toBe("NULO");
    expect(emailDoVivo(ORG_A)).toBe("outro@cliente.com");
  });

  it("trocar mantém o mesmo link, diz se mudou e não toca na outra empresa", () => {
    const antesB = emailDoVivo(ORG_B);
    const trocar = `select mudou from public.fn_billing_link_de_pagamento_trocar_email('${ORG_A}', 'Novo@Cliente.com');`;
    expect(sql(trocar)).toBe("t");
    expect(sql(trocar)).toBe("f");
    expect(vivos(ORG_A)).toBe(H("3"));
    expect(emailDoVivo(ORG_A)).toBe("novo@cliente.com");
    expect(emailDoVivo(ORG_B)).toBe(antesB);
  });

  it("revogar apaga o e-mail; sem link vivo, trocar não devolve linha nem ressuscita o e-mail", () => {
    sql(`select public.fn_billing_link_de_pagamento_revogar('${ORG_A}', '${DONO}');`);
    expect(emailDe(H("3"))).toBe("NULO");
    expect(sql(`select count(*) from public.fn_billing_link_de_pagamento_trocar_email('${ORG_A}', 'novo@cliente.com');`)).toBe("0");
    expect(sql(`select count(*) from public.fn_billing_link_de_pagamento_trocar_email('eeeeeeee-1266-4000-8000-0000000000ff', 'novo@cliente.com');`)).toBe("0");
    expect(emailDe(H("3"))).toBe("NULO");
  });

  it("e-mail fora do formato é recusado pelas funções e pelo check da tabela", () => {
    const longo = `${"a".repeat(250)}@b.co`;
    for (const ruim of ["", "sem-arroba", "a@b", "a b@c.com", longo]) {
      expect(erroDe(`select * from public.fn_billing_link_de_pagamento_gerar('${ORG_A}', '${H("4")}', '${DONO}', '${ruim}');`)).toMatch(/billing_email_invalido/);
      expect(erroDe(`select * from public.fn_billing_link_de_pagamento_trocar_email('${ORG_B}', '${ruim}');`)).toMatch(/billing_email_invalido/);
    }
    expect(erroDe(`select * from public.fn_billing_link_de_pagamento_trocar_email('${ORG_B}', null);`)).toMatch(/billing_email_invalido/);
    for (const ruim of ["Maiuscula@cliente.com", " a@cliente.com", "sem-arroba", longo]) {
      expect(erroDe(`update public.billing_links_de_pagamento set email_cobranca = '${ruim}' where token_hash = '${HASH_B}';`)).toMatch(
        /billing_links_de_pagamento_email_formato/,
      );
    }
  });
});

describe("as leituras do link citam colunas que existem", () => {
  // Os testes unitários dublam o cliente do Supabase: uma coluna inexistente passa neles e derruba
  // toda página /pagar em produção (foi o caso de `organizations.name`).
  const fonte = readFileSync("lib/billing/link-de-pagamento/db-supabase.ts", "utf8");
  const leituras = [...fonte.matchAll(/\.from\("([a-z_]+)"\)\s*\.select\("([^"]+)"\)/g)].map((m) => ({
    tabela: m[1]!,
    // O embed (`billing_plans(code)`) é relação, não coluna.
    colunas: m[2]!.replace(/,?\s*[a-z_]+\([^)]*\)/g, ""),
  }));

  it("a varredura achou as quatro leituras do arquivo", () => {
    expect(leituras.map((l) => l.tabela).sort()).toEqual([
      "billing_contracts",
      "billing_links_de_pagamento",
      "billing_links_de_pagamento",
      "organizations",
    ]);
  });

  it.each(leituras)("$tabela: $colunas", ({ tabela, colunas }) => {
    expect(erroDe(`select ${colunas} from public.${tabela} limit 0;`)).toBe("ok");
  });
});
