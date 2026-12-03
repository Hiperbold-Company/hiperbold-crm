import { describe, expect, it } from "vitest";

import { sql } from "./gov-helpers";

/**
 * `email_send_log` (migration 1033): RLS ligada, sem policy, e nenhum papel do PostgREST
 * além do `service_role` toca a tabela. `authenticated` e `anon` não leem nem escrevem.
 */
describe("email_send_log — só o service role", () => {
  it("RLS ligada e nenhuma policy", () => {
    const rls = sql(
      "select relrowsecurity from pg_class where oid = 'public.email_send_log'::regclass;",
    );
    expect(rls.trim().split("\n").pop()).toBe("t");
    const policies = sql("select count(*) from pg_policies where tablename = 'email_send_log';");
    expect(policies.trim().split("\n").pop()).toBe("0");
  });

  it("anon e authenticated não têm privilégio nenhum; service_role não apaga a tabela nem edita linha", () => {
    for (const papel of ["anon", "authenticated"]) {
      for (const priv of ["SELECT", "INSERT", "UPDATE", "DELETE"]) {
        const r = sql(`select has_table_privilege('${papel}', 'public.email_send_log', '${priv}');`);
        expect(r.trim().split("\n").pop(), `${papel} ${priv}`).toBe("f");
      }
    }
    for (const priv of ["SELECT", "INSERT", "DELETE"]) {
      const r = sql(`select has_table_privilege('service_role', 'public.email_send_log', '${priv}');`);
      expect(r.trim().split("\n").pop(), `service_role ${priv}`).toBe("t");
    }
    const upd = sql(`select has_table_privilege('service_role', 'public.email_send_log', 'UPDATE');`);
    expect(upd.trim().split("\n").pop(), "service_role UPDATE").toBe("f");
  });

  it("authenticated não lê nenhuma linha (consulta como o papel)", () => {
    sql(`insert into public.email_send_log (kind, to_masked, status) values ('teste', 'a***@b.c', 'enviado');`);
    expect(() => sql(`set role authenticated; select count(*) from public.email_send_log;`)).toThrow(
      /permission denied/i,
    );
  });

  it("nem o admin da PRÓPRIA organização lê ou escreve (JWT simulado); anon também barrado", () => {
    const ORG = "e1033000-0000-4000-8000-000000000001";
    const USER = "e1033000-1111-4000-8000-000000000001";
    sql(`
      insert into auth.users (id, email) values ('${USER}', 'log-emails@invariant.test') on conflict (id) do nothing;
      insert into public.organizations (id, slug, legal_name, display_name)
        values ('${ORG}', 'leva2-log-emails', 'Log Emails', 'Log Emails') on conflict (id) do nothing;
      insert into public.user_organizations (user_id, organization_id, role, accepted_at)
        values ('${USER}', '${ORG}', 'admin', now()) on conflict do nothing;
      insert into public.email_send_log (organization_id, kind, to_masked, status)
        values ('${ORG}', 'teste', 'c***@d.e', 'enviado');
    `);
    // controle positivo: a linha da organização existe (lida como dono do banco)
    expect(
      sql(`select count(*) from public.email_send_log where organization_id = '${ORG}';`).trim().split("\n").pop(),
    ).not.toBe("0");
    const comoMembro = (q: string) =>
      sql(`set role authenticated;
        select set_config('request.jwt.claims', '{"sub":"${USER}","role":"authenticated"}', false);
        ${q}`);
    expect(() => comoMembro(`select count(*) from public.email_send_log where organization_id = '${ORG}';`)).toThrow(
      /permission denied/i,
    );
    expect(() =>
      comoMembro(`insert into public.email_send_log (organization_id, kind, to_masked, status)
        values ('${ORG}', 'teste', 'x***@y.z', 'enviado');`),
    ).toThrow(/permission denied/i);
    expect(() => comoMembro(`delete from public.email_send_log where organization_id = '${ORG}';`)).toThrow(
      /permission denied/i,
    );
    expect(() => sql(`set role anon; select count(*) from public.email_send_log;`)).toThrow(/permission denied/i);
  });
});
