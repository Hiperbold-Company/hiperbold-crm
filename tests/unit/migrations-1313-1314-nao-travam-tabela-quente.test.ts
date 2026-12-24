/**
 * Migrations 1313 e 1314, pelo texto: são aplicadas com o produto no ar. O comportamento no banco (espera de 3 s,
 * reaplicação, travas de suporte) está em `tests/invariants/sessao-nao-alcanca-o-que-e-do-servidor.test.ts`; aqui
 * fica o que se decide sem Postgres.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const DIR = join(process.cwd(), "supabase", "migrations");
const semComentario = (sql: string) => sql.replace(/^\s*--.*$/gm, "");
const migration = (numero: string) =>
  semComentario(readFileSync(join(DIR, readdirSync(DIR).find((f) => f.includes(`_${numero}_`))!), "utf8"));
const BASELINE = semComentario(readFileSync(join(process.cwd(), "supabase", "baseline.sql"), "utf8"));

const BLOCO_DO = /^do (\$[a-z0-9_]*\$)\n[\s\S]*?^\1;/gm;
/** Comandos que pegam trava forte na tabela. */
const TRAVA = /\b(create|drop|alter)\s+(or\s+replace\s+)?(trigger|policy|table|index)\b/i;
const bloco = (sql: string, rotulo: string) => {
  const inicio = sql.lastIndexOf(`do $${rotulo}$`);
  expect(inicio, rotulo).toBeGreaterThan(-1);
  return sql.slice(inicio, sql.indexOf(`$${rotulo}$;`, inicio));
};

describe.each(["1313", "1314"])("migration %s", (numero) => {
  const sql = migration(numero);

  it("não recria as travas de suporte de todas as tabelas", () => {
    expect(sql).not.toContain("fn_aplicar_travas_de_suporte");
  });

  it("todo comando que trava tabela está num bloco que põe a espera de 3 s antes dele", () => {
    const blocos = [...sql.matchAll(BLOCO_DO)].map((m) => m[0]).filter((b) => TRAVA.test(b));
    expect(blocos.length).toBeGreaterThan(0);
    for (const b of blocos) {
      const espera = b.indexOf("perform set_config('lock_timeout', '3s', true);");
      expect(espera, b.slice(0, 60)).toBeGreaterThan(-1);
      expect(espera, b.slice(0, 60)).toBeLessThan(b.search(TRAVA));
    }
    expect(sql.replace(BLOCO_DO, "")).not.toMatch(TRAVA);
    expect(sql).not.toMatch(/\breset\s+lock_timeout/i);
  });

  it("toda tabela que perde a escrita da sessão perde também as três travas de suporte", () => {
    const grants = bloco(sql, `hb_${numero}_grants`);
    const revogadas = [...grants.matchAll(/revoke (?:insert, update, delete[^;]*?|all )\s*on ([^;]*?)\s+from/g)]
      .flatMap((m) => [...m[1]!.matchAll(/public\.([a-z_]+)/g)].map((t) => t[1]!))
      // Na 1314 o arquivo de recebimentos só perde a leitura: a escrita e as travas saíram na 1313.
      .filter((t) => numero === "1313" || t !== "webhook_events_log");
    const soltas = [...(/foreach v_tabela in array array\[([^\]]+)\]/.exec(grants)?.[1] ?? "").matchAll(/'([a-z_]+)'/g)].map((m) => m[1]!);
    expect(revogadas.length).toBeGreaterThan(0);
    expect([...soltas].sort()).toEqual([...revogadas].sort());
    for (const cmd of ["insert", "update", "delete"]) {
      expect(grants).toContain(`drop policy if exists support_write_${cmd} on public.%I`);
    }
  });
});

describe("baseline e migrations dizem o mesmo", () => {
  it.each([
    ["1313", "hb_1313_contacts"],
    ["1313", "hb_1313_conversations"],
    ["1313", "hb_1313_conversations_exclusao"],
    ["1314", "hb_1314_grants"],
  ])("%s: bloco %s idêntico", (numero, rotulo) => {
    expect(bloco(BASELINE, rotulo)).toBe(bloco(migration(numero), rotulo));
  });

  it("1313: o bloco dos privilégios só difere em channel_sessions, que no baseline é da 1314", () => {
    const daMigration = bloco(migration("1313"), "hb_1313_grants")
      .replace(/^ *\('channel_sessions'.*\n/m, "")
      .replace(/\n\s+and \(alvo\.tabela <> 'channel_sessions'[^\n]*;/, ";");
    expect(bloco(BASELINE, "hb_1313_grants")).toBe(daMigration);
  });
});
