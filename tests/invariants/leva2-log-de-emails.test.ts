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
  });

  it("authenticated não lê nenhuma linha (consulta como o papel)", () => {
    sql(`insert into public.email_send_log (kind, to_masked, status) values ('teste', 'a***@b.c', 'enviado');`);
    expect(() => sql(`set role authenticated; select count(*) from public.email_send_log;`)).toThrow(
      /permission denied/i,
    );
  });
});
