/**
 * `fn_calendar_service_person_available` lê o fim de janela 23:59 como meia-noite,
 * igual ao TS (`minutoDoFimDaJanela`). Jornada em UTC, sem conta de fuso.
 */
import { randomUUID } from "node:crypto";

import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const pool = new pg.Pool({
  connectionString:
    process.env.TEST_DATABASE_URL ??
    `postgresql://postgres:postgres@127.0.0.1:${process.env.TEST_DB_PORT ?? 54329}/postgres`,
});

const org = randomUUID();
const pessoa = randomUUID();

async function cabe(fim: string, inicio: string, termino: string): Promise<boolean> {
  await pool.query(
    "insert into attendant_availability(organization_id,user_id,is_available,schedule) values($1,$2,true,$3) on conflict(organization_id,user_id) do update set is_available=true,schedule=excluded.schedule",
    [org, pessoa, { timezone: "UTC", windows: [{ dow: 1, start: "22:00", end: fim }] }],
  );
  const { rows } = await pool.query<{ ok: boolean }>(
    "select public.fn_calendar_service_person_available($1,$2,$3::timestamptz,$4::timestamptz) as ok",
    [org, pessoa, inicio, termino],
  );
  return rows[0]?.ok === true;
}

beforeAll(async () => {
  await pool.query(
    "insert into organizations(id,slug,legal_name,display_name) values($1::uuid,$2,'Fim do dia','Fim do dia')",
    [org, `fim-do-dia-${org.slice(0, 8)}`],
  );
  await pool.query("insert into auth.users(id,email) values($1,$2)", [pessoa, `${pessoa}@fim.test`]);
  await pool.query(
    "insert into user_organizations(organization_id,user_id,role,accepted_at) values($1,$2,'agent',now())",
    [org, pessoa],
  );
});

afterAll(() => pool.end());

describe("fim de janela 23:59 no banco", () => {
  // 2027-01-04 é segunda-feira (dow 1).
  it.each(["23:59", "24:00"])("22:00–%s comporta 23:00–24:00", async (fim) => {
    expect(await cabe(fim, "2027-01-04T23:00:00Z", "2027-01-05T00:00:00Z")).toBe(true);
  });

  it("os outros fins seguem exclusivos", async () => {
    expect(await cabe("23:58", "2027-01-04T23:00:00Z", "2027-01-05T00:00:00Z")).toBe(false);
    expect(await cabe("23:58", "2027-01-04T22:00:00Z", "2027-01-04T23:00:00Z")).toBe(true);
  });
});
