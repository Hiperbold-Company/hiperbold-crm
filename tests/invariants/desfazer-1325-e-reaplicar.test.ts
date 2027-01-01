/** `hiperbold/desfazer/desfazer-1325.sql` volta ao estado anterior por inteiro, e reaplicar a 1325 devolve o mesmo banco. */
import { readFileSync } from "node:fs";

import { expect, it } from "vitest";

import { motivoDoErro, sql } from "./psql-transporte";

const MIGRATION = readFileSync("supabase/migrations/20261222145200_1325_exclusao_respeita_prazo_extra.sql", "utf8");
const DESFAZER = readFileSync("hiperbold/desfazer/desfazer-1325.sql", "utf8");

/** Funções e gatilhos que a 1325 toca, com corpo e permissões. */
const FOTO = `
  select p.oid::regprocedure::text || ' ' || md5(pg_get_functiondef(p.oid)) || ' ' || coalesce(p.proacl::text, '')
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'public' and (p.proname like 'fn_exclusao%' or p.proname like 'fn_billing_contracts%' or p.proname = 'fn_billing_estender_carencia')
  union all
  select tgname || ' ' || pg_get_triggerdef(oid) from pg_trigger
   where tgrelid = 'public.billing_contracts'::regclass and not tgisinternal
   order by 1;`;

it("desfazer e reaplicar a 1325 devolve o mesmo banco, e a falha no meio não deixa metade", () => {
  const inicial = sql(FOTO);
  expect(inicial).toContain("fn_exclusao_data_da_manual");

  // Falha no fim: nada do que veio antes fica.
  const quebrado = DESFAZER.replace(/^commit;$/m, "select 1/0;\ncommit;");
  expect(quebrado).not.toBe(DESFAZER);
  let motivo = "";
  try {
    sql(quebrado);
  } catch (err) {
    motivo = motivoDoErro(err);
  }
  expect(motivo).toContain("division by zero");
  expect(sql(FOTO)).toBe(inicial);

  sql(DESFAZER);
  const desfeito = sql(FOTO);
  expect(desfeito).not.toContain("fn_exclusao_data_da_manual");
  expect(desfeito).toContain("fn_exclusao_programar(uuid,timestamp with time zone,uuid) ");

  sql(MIGRATION);
  expect(sql(FOTO)).toBe(inicial);
});
