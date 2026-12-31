import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import pg from "pg";

import { inboundsNaoRespondidos } from "@/lib/agent-engine/agent/inbound-turn";
import { getLeadContext } from "@/lib/agent-engine/edge/crm/get-lead-context";
import { respostaFicouObsoleta } from "@/lib/agent-engine/agent/turno-ja-respondido";
import { jaNaoHaOQueResponder } from "@/lib/agent-engine/queue/espera-de-saldo";
import { mensagensDoClienteSemResposta } from "@/workers/ai-sentiment-worker.pedidos";

/**
 * A saudação automática do app WhatsApp Business é uma saída MAIS NOVA que a
 * mensagem do lead, e as consultas que perguntam "já respondemos?" a liam como
 * resposta. Aqui elas rodam contra o `baseline.sql` de verdade.
 */
const container = process.env.TEST_DB_CONTAINER;
if (!container) {
  throw new Error("TEST_DB_CONTAINER not set — rode via `pnpm test:db` (scripts/test-db.sh)");
}
const pool = new pg.Pool({
  connectionString: `postgresql://postgres:postgres@127.0.0.1:${Number(process.env.TEST_DB_PORT ?? 54329)}/postgres`,
  max: 2,
});

const ORG = "5a0da0a0-0000-4000-8000-000000000001";
const SESSAO = "5a0da0a0-0000-4000-8000-000000000002";
/** Contato e conversa novos a cada caso (`beforeEach`). */
let CONTATO = "";
let CONVERSA = "";
let caso = 0;
const PERGUNTA = "quero falar com um atendente";

/**
 * `atrasoMs`: quanto antes de agora a mensagem foi escrita (e gravada). O
 * instante vai truncado ao milissegundo — os canais carimbam a conversa com o
 * `sent_at` da linha, e o `Date` do JS não guarda microssegundo.
 */
async function mensagem(
  direction: "inbound" | "outbound",
  body: string,
  metadata: object = {},
  atrasoMs = 0,
) {
  const { rows } = await pool.query<{ sent_at: Date }>(
    `insert into messages (organization_id, conversation_id, channel_session_id, contact_id, type,
                           direction, status, body, sent_via, sent_at, created_at, metadata)
     values ($1, $2, $3, $4, 'text', $5, $6, $7, 'external_device',
             date_trunc('milliseconds', clock_timestamp() - $9 * interval '1 millisecond'),
             clock_timestamp() - $9 * interval '1 millisecond', $8)
     returning sent_at`,
    [ORG, CONVERSA, SESSAO, CONTATO, direction, direction === "inbound" ? "delivered" : "sent", body, metadata, atrasoMs],
  );
  await pool.query("select fn_mark_conversation_message($1, $2, $3, $4)", [
    CONVERSA,
    direction,
    body,
    rows[0]!.sent_at,
  ]);
}
const saudacao = (atrasoMs = 0) => mensagem("outbound", "Olá!", { resposta_automatica_do_app: true }, atrasoMs);

async function leituras() {
  const contexto = await getLeadContext(
    pool,
    {} as never,
    { tenantId: ORG, leadId: CONTATO, conversationId: CONVERSA, fuso: "America/Sao_Paulo", lerDocumentos: true },
    { historyLimit: 20, maxTokens: 100_000 },
  );
  if (!contexto.ok) throw new Error(`contexto não lido: ${contexto.error.code}`);
  return {
    turno: inboundsNaoRespondidos(contexto.context.messages),
    jev: await mensagensDoClienteSemResposta(pool, ORG, CONVERSA),
    encerraOJob: await jaNaoHaOQueResponder(pool, {
      kind: "inbound_turn",
      organization_id: ORG,
      payload: { conversation_id: CONVERSA },
    }),
  };
}

beforeAll(async () => {
  await pool.query(
    `insert into organizations (id, slug, legal_name, display_name)
     values ($1, 'saudacao-automatica', 'Saudacao', 'Saudacao') on conflict (id) do nothing`,
    [ORG],
  );
  await pool.query(
    `insert into channel_sessions (id, organization_id, waha_session_name, status, webhook_secret_encrypted)
     values ($1, $2, 'saudacao-automatica', 'WORKING', '\\x00'::bytea) on conflict (id) do nothing`,
    [SESSAO, ORG],
  );
});

beforeEach(async () => {
  caso += 1;
  CONTATO = `5a0da0a0-0000-4000-8000-0000000001${String(caso).padStart(2, "0")}`;
  CONVERSA = `5a0da0a0-0000-4000-8000-0000000002${String(caso).padStart(2, "0")}`;
  await pool.query(
    "insert into contacts (id, organization_id, name, phone_number) values ($1, $2, 'Lead', $3)",
    [CONTATO, ORG, `+55119000001${String(caso).padStart(2, "0")}`],
  );
  await pool.query(
    `insert into conversations (id, organization_id, contact_id, channel_session_id, status, is_group)
     values ($1, $2, $3, $4, 'open', false)`,
    [CONVERSA, ORG, CONTATO, SESSAO],
  );
});

afterAll(async () => {
  await pool.end();
});

describe("a saudação automática não conta como resposta", () => {
  it("lead escreveu e o app saudou: a pergunta segue aberta nas três leituras", async () => {
    await mensagem("inbound", PERGUNTA);
    await saudacao();
    expect(await leituras()).toEqual({ turno: [PERGUNTA], jev: [PERGUNTA], encerraOJob: false });
  });

  it("uma pessoa respondeu depois da saudação: respondida nas três", async () => {
    await mensagem("inbound", PERGUNTA);
    await saudacao();
    await mensagem("outbound", "Oi, aqui é da equipe");
    expect(await leituras()).toEqual({ turno: [], jev: [], encerraOJob: true });
  });
});

/** O que `fn_mark_conversation_message` deixou na conversa. */
async function conversa() {
  const { rows } = await pool.query<{
    awaiting_since: Date | null;
    last_inbound_at: Date | null;
    last_outbound_at: Date | null;
    unread_count_for_assignee: number;
  }>(
    `select awaiting_since, last_inbound_at, last_outbound_at, unread_count_for_assignee
       from conversations where id = $1`,
    [CONVERSA],
  );
  return rows[0]!;
}
const instanteDa = async (body: string) =>
  (
    await pool.query<{ sent_at: Date }>(
      "select sent_at from messages where conversation_id = $1 and body = $2 order by sent_at desc limit 1",
      [CONVERSA, body],
    )
  ).rows[0]!.sent_at.getTime();

describe("o carimbo da conversa (D-262): a saudação anda o relógio de saída, mas não responde", () => {
  it("entrada → saudação → entrada: não lidas somam, a espera fica na primeira, e a saída é a da saudação", async () => {
    await mensagem("inbound", PERGUNTA);
    const primeira = await instanteDa(PERGUNTA);
    await saudacao();
    let c = await conversa();
    // `last_outbound_at` é a régua do gatilho "contato sem resposta" (decisão do dono).
    expect(c.last_outbound_at?.getTime()).toBe(await instanteDa("Olá!"));
    expect(c.awaiting_since?.getTime()).toBe(primeira);
    expect(c.unread_count_for_assignee).toBe(1);

    await mensagem("inbound", "alguém aí?");
    c = await conversa();
    expect(c.awaiting_since?.getTime()).toBe(primeira);
    expect(c.unread_count_for_assignee).toBe(2);
  });

  it("controle: a resposta de uma pessoa zera as não lidas e fecha a espera", async () => {
    await mensagem("inbound", PERGUNTA);
    await saudacao();
    await mensagem("outbound", "Oi, aqui é da equipe");
    const c = await conversa();
    expect(c.unread_count_for_assignee).toBe(0);
    expect(c.awaiting_since?.getTime()).toBe(c.last_inbound_at?.getTime());

    // E a entrada seguinte abre espera NOVA, a partir dela.
    await mensagem("inbound", "obrigado");
    expect((await conversa()).awaiting_since?.getTime()).toBe(await instanteDa("obrigado"));
  });
});

describe("resposta obsoleta (D-262): a saudação não encurta a espera do cliente", () => {
  const TETO_MS = 5 * 60_000;
  /** Turno que leu a conversa até a primeira entrada; depois chegou outra. */
  async function obsoleta(saidaNoMeio: () => Promise<void>): Promise<boolean> {
    await mensagem("inbound", PERGUNTA, {}, 10 * 60_000);
    await saidaNoMeio();
    const { rows } = await pool.query<{ id: string }>(
      `insert into job_queue (organization_id, contact_id, kind, payload, status, attempts)
       values ($1, $2, 'inbound_turn',
               jsonb_build_object('ultima_inbound_vista_em', (clock_timestamp() - interval '10 minutes')::text),
               'done', 1)
       returning id`,
      [ORG, CONTATO],
    );
    await mensagem("inbound", "alguém aí?");
    return respostaFicouObsoleta(pool, { organizationId: ORG, conversationId: CONVERSA, jobId: rows[0]!.id }, TETO_MS);
  }

  it("o cliente espera há 10 min (a saudação não o respondeu): passou do teto, a resposta sai", async () => {
    expect(await obsoleta(() => saudacao(10 * 60_000 - 1_000))).toBe(false);
  });

  it("controle: uma pessoa respondeu no meio — a pendência é só a mensagem nova, e a resposta velha não sai", async () => {
    expect(await obsoleta(() => mensagem("outbound", "Oi, aqui é da equipe", {}, 10 * 60_000 - 1_000))).toBe(true);
  });
});
