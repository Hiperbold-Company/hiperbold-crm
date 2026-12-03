/**
 * Migration 1084 (D-249, defeito antigo): `fn_reserve_channel_connection` com onboarding escolhia a linha WAHA
 * de onboarding mais ANTIGA (`order by created_at limit 1`), arquivada ou não. Com uma arquivada mais velha e
 * uma viva, ressuscitava a arquivada e deixava a viva de lado: duas conexões vivas de onboarding.
 *
 * Agora a viva vence; a arquivada só é escolhida quando é a única (a ressurreição pelo onboarding é desenho:
 * `tests/unit/canal-arquivado-caminho-de-volta.test.ts`). E a reativação acontece no finish, não na reserva:
 * é por isso que `connect-waha.ts` decide `channel.reactivated` pelo que o finish devolve.
 *
 * Roda via `pnpm test:db tests/invariants/reserva-do-onboarding-prefere-linha-viva.test.ts`.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Pool } from "pg";

if (!process.env.TEST_DB_CONTAINER) throw new Error("Rode via pnpm test:db");
const pool = new Pool({ connectionString: `postgresql://postgres:postgres@127.0.0.1:${process.env.TEST_DB_PORT}/postgres` });
const actor = randomUUID();
beforeAll(async () => {
  await pool.query("insert into auth.users(id,email) values($1,$2)", [actor, `reserva-viva-${actor}@invariant.test`]);
});
afterAll(() => pool.end());

async function reservar(org: string) {
  const client = await pool.connect();
  try {
    await client.query("begin");
    await client.query("set local role authenticated");
    await client.query("select set_config('request.jwt.claims',$1,true)", [JSON.stringify({ sub: actor, aal: "aal1" })]);
    const r = await client.query("select fn_reserve_channel_connection($1,$2,$3,null,true) result", [org, randomUUID(), "b".repeat(64)]);
    await client.query("commit");
    return r.rows[0].result as { channel: { id: string; archived_at: string | null }; receipt_id: string; lease_token: string };
  } catch (e) {
    await client.query("rollback");
    throw e;
  } finally {
    client.release();
  }
}

async function novaOrg(): Promise<string> {
  const org = randomUUID();
  await pool.query("insert into organizations(id,slug,legal_name,display_name) values($1,$2,'Reserva viva','Reserva viva')", [org, org]);
  await pool.query("insert into user_organizations(organization_id,user_id,role,accepted_at) values($1,$2,'admin',now())", [org, actor]);
  return org;
}

async function linhaDeOnboarding(org: string, opts: { arquivada: boolean; criadaEm: string }): Promise<string> {
  const id = randomUUID();
  await pool.query(
    `insert into channel_sessions(id,organization_id,waha_session_name,engine,webhook_path_token,webhook_secret_encrypted,
       status,daily_message_limit,metadata,created_at,archived_at)
     values($1,$2,$3,'NOWEB',$4,'\\x00'::bytea,$5,250,'{"onboarding":true}'::jsonb,$6,$7)`,
    [
      id,
      org,
      `org_${org.replace(/-/g, "").slice(0, 8)}_${id.replace(/-/g, "")}`,
      randomUUID().replace(/-/g, ""),
      opts.arquivada ? "STOPPED" : "SCAN_QR_CODE",
      opts.criadaEm,
      opts.arquivada ? opts.criadaEm : null,
    ],
  );
  return id;
}

describe("1084: a reserva do onboarding prefere a linha viva", () => {
  it("arquivada mais antiga e viva mais nova: escolhe a viva e não ressuscita a arquivada", async () => {
    const org = await novaOrg();
    const arquivada = await linhaDeOnboarding(org, { arquivada: true, criadaEm: "2026-01-01T00:00:00Z" });
    const viva = await linhaDeOnboarding(org, { arquivada: false, criadaEm: "2026-02-01T00:00:00Z" });

    const r = await reservar(org);
    expect(r.channel.id).toBe(viva);
    const { rows } = await pool.query("select archived_at from channel_sessions where id=$1", [arquivada]);
    expect(rows[0].archived_at, "a arquivada foi mexida").not.toBeNull();
  });

  it("CONTROLE: só a arquivada existe → ela é escolhida, segue arquivada na reserva e o finish a reativa", async () => {
    const org = await novaOrg();
    const arquivada = await linhaDeOnboarding(org, { arquivada: true, criadaEm: "2026-01-01T00:00:00Z" });

    const r = await reservar(org);
    expect(r.channel.id).toBe(arquivada);
    expect(r.channel.archived_at, "a reserva não desarquiva: quem desarquiva é o finish").not.toBeNull();

    const fim = await pool.query("select fn_finish_channel_connection($1,$2,$3,'SCAN_QR_CODE') r", [org, r.receipt_id, r.lease_token]);
    expect(fim.rows[0].r.archived_at).toBeNull();
  });
});
