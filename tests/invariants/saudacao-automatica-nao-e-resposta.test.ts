import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import pg from "pg";

import { inboundsNaoRespondidos } from "@/lib/agent-engine/agent/inbound-turn";
import { getLeadContext } from "@/lib/agent-engine/edge/crm/get-lead-context";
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

async function mensagem(direction: "inbound" | "outbound", body: string, metadata: object = {}) {
  const { rows } = await pool.query<{ sent_at: Date }>(
    `insert into messages (organization_id, conversation_id, channel_session_id, contact_id, type,
                           direction, status, body, sent_via, sent_at, metadata)
     values ($1, $2, $3, $4, 'text', $5, $6, $7, 'external_device', clock_timestamp(), $8)
     returning sent_at`,
    [ORG, CONVERSA, SESSAO, CONTATO, direction, direction === "inbound" ? "delivered" : "sent", body, metadata],
  );
  await pool.query("select fn_mark_conversation_message($1, $2, $3, $4)", [
    CONVERSA,
    direction,
    body,
    rows[0]!.sent_at,
  ]);
}
const saudacao = () => mensagem("outbound", "Olá!", { resposta_automatica_do_app: true });

async function leituras() {
  const contexto = await getLeadContext(
    pool,
    {} as never,
    { tenantId: ORG, leadId: CONTATO, conversationId: CONVERSA, fuso: "America/Sao_Paulo" },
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
