import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import pg from "pg";

import type * as InboundTurn from "@/lib/agent-engine/agent/inbound-turn";
import type * as TurnoJaRespondido from "@/lib/agent-engine/agent/turno-ja-respondido";
import type * as Tabela from "@/lib/agent-engine/guardrails/promise/table";

/**
 * O SQL de três leituras do turno, contra o banco de verdade:
 *   1. `loadOutrasMensagensDoTurno`: quais mensagens do cliente, além da do job,
 *      o turno responde (as vistas depois e as de turno descartado);
 *   2. `respostaFicouObsoleta`: reação não descarta a resposta;
 *   3. `loadPromiseTable`: a moeda da empresa vem junto da tabela.
 * O comportamento do turno em cima delas está em
 * `tests/unit/turno-descarta-antes-da-primeira-bolha.test.ts`.
 */
if (!process.env.TEST_DB_CONTAINER) {
  throw new Error("TEST_DB_CONTAINER not set — rode via `pnpm test:db` (scripts/test-db.sh)");
}
process.env.NEXT_PUBLIC_SUPABASE_URL ??= "https://placeholder.supabase.co";
process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ??= "placeholder-anon";
process.env.SUPABASE_SERVICE_ROLE_KEY ??= "placeholder-service";

const PORT = Number(process.env.TEST_DB_PORT ?? 54329);
const pool = new pg.Pool({
  connectionString: `postgresql://postgres:postgres@127.0.0.1:${PORT}/postgres`,
  max: 2,
});

const ORG = "ddd20000-0000-4000-8000-000000000001";
const CONTACT = "ddd20000-0000-4000-8000-000000000002";
const SESSION = "ddd20000-0000-4000-8000-000000000003";
const CONV = "ddd20000-0000-4000-8000-000000000004";

let turno: typeof InboundTurn;
let regua: typeof TurnoJaRespondido;
let tabela: typeof Tabela;

/** `seg` segundos atrás: a régua da resposta obsoleta compara com `now()`. */
const ha = (seg: number): string => new Date(Date.now() - seg * 1000).toISOString();

async function mensagem(
  direction: "inbound" | "outbound",
  body: string,
  em: string,
  extra: { type?: string; metadata?: Record<string, unknown> } = {},
): Promise<string> {
  const id = crypto.randomUUID();
  await pool.query(
    `insert into messages (id, organization_id, conversation_id, channel_session_id, contact_id,
       type, direction, status, body, sent_via, sent_at, created_at, metadata)
     values ($1,$2,$3,$4,$5,$6,$7,$11,$8,$12,$9,$9,$10)`,
    [
      id, ORG, CONV, SESSION, CONTACT, extra.type ?? "text", direction, body, em, extra.metadata ?? {},
      direction === "inbound" ? "delivered" : "sent",
      direction === "inbound" ? "external_device" : "ai",
    ],
  );
  return id;
}

async function job(inboundId: string, vistoAte: string, descartado = false): Promise<string> {
  const id = crypto.randomUUID();
  await pool.query(
    `insert into job_queue (id, organization_id, contact_id, kind, payload, status, attempts)
     values ($1,$2,$3,'inbound_turn',$4,'done',1)`,
    [
      id,
      ORG,
      CONTACT,
      {
        conversation_id: CONV,
        inbound_message_id: inboundId,
        ultima_inbound_vista_em: vistoAte,
        ...(descartado ? { motivo_do_descarte: "resposta_obsoleta" } : {}),
      },
    ],
  );
  return id;
}

const outras = async (inboundMessageId: string, jobId: string) =>
  (
    await turno.loadOutrasMensagensDoTurno(pool, {
      tenantId: ORG,
      contactId: CONTACT,
      conversationId: CONV,
      inboundMessageId,
      lerDocumentos: true,
      jobId,
    })
  ).map((o) => `${o.antes ? "antes" : "depois"}:${o.body}`);

beforeAll(async () => {
  turno = await import("@/lib/agent-engine/agent/inbound-turn");
  regua = await import("@/lib/agent-engine/agent/turno-ja-respondido");
  tabela = await import("@/lib/agent-engine/guardrails/promise/table");
  await pool.query(
    `insert into organizations (id, slug, legal_name, display_name)
     values ($1,'turno-descartado','Turno Descartado','Turno Descartado') on conflict (id) do nothing`,
    [ORG],
  );
  await pool.query(
    `insert into channel_sessions (id, organization_id, waha_session_name, status, webhook_secret_encrypted)
     values ($1,$2,'turno-descartado-session','WORKING','\\x00'::bytea) on conflict (id) do nothing`,
    [SESSION, ORG],
  );
});

beforeEach(async () => {
  for (const t of ["messages", "job_queue", "conversations", "contacts"]) {
    await pool.query(`delete from ${t} where organization_id = $1`, [ORG]);
  }
  await pool.query(
    `insert into contacts (id, organization_id, name, phone_number)
     values ($1,$2,'Tina de teste','+5511900000777')`,
    [CONTACT, ORG],
  );
  await pool.query(
    `insert into conversations (id, organization_id, contact_id, channel_session_id, status, is_group)
     values ($1,$2,$3,$4,'ai_handling',false)`,
    [CONV, ORG, CONTACT, SESSION],
  );
});

describe("as outras mensagens que o turno responde", () => {
  it("as vistas depois da do job entram; a que chegou depois da marca, não", async () => {
    const oi = await mensagem("inbound", "oi", ha(60));
    const vista = ha(50);
    await mensagem("inbound", "quanto custa?", vista);
    await mensagem("inbound", "ainda não vista", ha(40));
    expect(await outras(oi, await job(oi, vista))).toEqual(["depois:quanto custa?"]);
  });

  it("a do turno descartado entra; a pendente antiga, sem descarte, não", async () => {
    await mensagem("inbound", "de ontem, sem IA", ha(90_000));
    const m1 = await mensagem("inbound", "quanto custa?", ha(60));
    await job(m1, ha(60), true);
    const em2 = ha(50);
    const m2 = await mensagem("inbound", "e tem fidelidade?", em2);
    expect(await outras(m2, await job(m2, em2))).toEqual(["antes:quanto custa?"]);
  });

  it("o que já teve resposta não volta; a saudação automática do app não conta como resposta", async () => {
    const m1 = await mensagem("inbound", "quanto custa?", ha(60));
    await job(m1, ha(60), true);
    await mensagem("outbound", "Olá! Já respondemos.", ha(58), {
      metadata: { resposta_automatica_do_app: true },
    });
    const em2 = ha(50);
    const m2 = await mensagem("inbound", "e tem fidelidade?", em2);
    const j2 = await job(m2, em2);
    expect(await outras(m2, j2)).toEqual(["antes:quanto custa?"]);
    await mensagem("outbound", "Custa 100.", ha(55));
    expect(await outras(m2, j2)).toEqual([]);
  });

  it("reação não é mensagem a responder", async () => {
    const oi = await mensagem("inbound", "oi", ha(60));
    const vista = ha(50);
    await mensagem("inbound", "👍", vista, { type: "reaction" });
    expect(await outras(oi, await job(oi, vista))).toEqual([]);
  });
});

describe("resposta obsoleta e reação", () => {
  const obsoleta = (jobId: string) =>
    regua.respostaFicouObsoleta(
      pool,
      { organizationId: ORG, conversationId: CONV, jobId },
      120_000,
    );

  it("reação sozinha não descarta; texto novo descarta, mesmo com reação depois dele", async () => {
    const em1 = ha(30);
    const m1 = await mensagem("inbound", "quanto custa?", em1);
    const j1 = await job(m1, em1);
    expect(await obsoleta(j1)).toBe(false);
    await mensagem("inbound", "❤️", ha(25), { type: "reaction" });
    expect(await obsoleta(j1)).toBe(false);
    await mensagem("inbound", "e tem fidelidade?", ha(20));
    expect(await obsoleta(j1)).toBe(true);
    await mensagem("inbound", "👍", ha(10), { type: "reaction" });
    expect(await obsoleta(j1)).toBe(true);
  });
});

describe("a tabela de preços traz a moeda da empresa", () => {
  it("devolve organizations.currency", async () => {
    await pool.query("update organizations set currency = 'USD' where id = $1", [ORG]);
    const { id } = await tabela.insertPromiseTableVersion(pool, {
      tenantId: ORG,
      values: { minPriceCents: 3900 },
    });
    await pool.query(
      `insert into promise_table_pointers (organization_id, version_id) values ($1,$2)
       on conflict (organization_id) do update set version_id = excluded.version_id`,
      [ORG, id],
    );
    expect(await tabela.loadPromiseTable(pool, ORG)).toEqual({
      table: { minPriceCents: 3900 },
      versionId: id,
      moeda: "USD",
    });
  });
});
