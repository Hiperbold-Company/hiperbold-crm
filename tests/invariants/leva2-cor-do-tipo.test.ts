import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { TOTAL_DE_CORES_DO_TIPO } from "@/lib/agenda/cor-do-tipo";
import { PALETA_DE_ETIQUETAS } from "@/lib/tags/cor-da-etiqueta";

/**
 * A COR DO TIPO DE AGENDAMENTO (migration 1038) — o banco e a paleta concordam.
 *
 * `calendar_event_types.color_slot` guarda a POSIÇÃO (1..8) na paleta fixa das
 * etiquetas. Se alguém aumentar a paleta sem mexer no CHECK, a tela ofereceria
 * um nono tom que o banco recusa — um 500 na cara de quem escolheu. Se alguém
 * apertar o CHECK, a tela ofereceria um tom que não grava. Este arquivo mede os
 * dois lados contra o banco com o baseline aplicado.
 *
 * Guarda de vacuidade: o SQL tem de devolver a coluna e o CHECK; um teste que
 * compara "nada" com "nada" passa.
 */

const container = process.env.TEST_DB_CONTAINER;
if (!container) {
  throw new Error(
    "TEST_DB_CONTAINER not set — rode esta suíte via `pnpm test:db` (scripts/test-db.sh)",
  );
}
const containerName: string = container;

function sql(query: string): string {
  return execFileSync(
    "docker",
    ["exec", "-i", containerName, "psql", "-U", "postgres", "-d", "postgres", "-v", "ON_ERROR_STOP=1", "-tA", "-f", "-"],
    { input: query, encoding: "utf8" },
  ).trim();
}

const MIGRATION = join(
  process.cwd(),
  "supabase",
  "migrations",
  "20261201121000_1038_cor_do_tipo_de_agendamento.sql",
);

describe("cor do tipo de agendamento — banco x paleta", () => {
  it("a coluna existe, é smallint e aceita nulo (nulo = sem cor)", () => {
    const linha = sql(
      `select data_type || '|' || is_nullable from information_schema.columns
        where table_schema='public' and table_name='calendar_event_types' and column_name='color_slot'`,
    );
    expect(linha, "color_slot não existe — instrumento quebrado ou baseline sem a 1038").toBe(
      "smallint|YES",
    );
  });

  it("o CHECK vai de 1 ao tamanho da paleta, e a paleta cabe nele", () => {
    const def = sql(
      `select pg_get_constraintdef(oid) from pg_constraint
        where conrelid = 'public.calendar_event_types'::regclass
          and conname = 'calendar_event_types_color_slot_valido'`,
    );
    expect(def, "constraint ausente").not.toBe("");
    const nums = [...def.matchAll(/\b(\d+)\b/g)].map((m) => Number(m[1]));
    expect(nums).toContain(1);
    expect(nums).toContain(PALETA_DE_ETIQUETAS.length);
    expect(Math.max(...nums)).toBe(TOTAL_DE_CORES_DO_TIPO);
  });

  it("a cor antiga em hex (migration 0186) continua fora: não há coluna `color`", () => {
    const n = sql(
      `select count(*) from information_schema.columns
        where table_schema='public' and table_name='calendar_event_types' and column_name='color'`,
    );
    expect(n).toBe("0");
  });

  it("reaplicar a migration não quebra nem duplica a constraint (idempotente)", () => {
    const corpo = readFileSync(MIGRATION, "utf8");
    sql(corpo);
    sql(corpo);
    const n = sql(
      `select count(*) from pg_constraint
        where conrelid = 'public.calendar_event_types'::regclass
          and conname = 'calendar_event_types_color_slot_valido'`,
    );
    expect(n).toBe("1");
  });

  it("o apêndice do baseline fica ANTES do bloco 1008, que segue sendo o último", () => {
    const baseline = readFileSync(join(process.cwd(), "supabase", "baseline.sql"), "utf8");
    const nosso = baseline.lastIndexOf("(migration 1038) ----");
    const ultimo = baseline.lastIndexOf("do $hb_1008_definer_pg_temp$");
    expect(nosso).toBeGreaterThan(-1);
    expect(ultimo).toBeGreaterThan(-1);
    expect(nosso).toBeLessThan(ultimo);
  });
});
