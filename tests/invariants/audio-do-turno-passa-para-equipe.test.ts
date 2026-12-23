import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import pg from "pg";

import { temAudioSemResposta } from "@/lib/agent-engine/agent/pausa-por-audio";

/**
 * ÁUDIO PASSA PARA A EQUIPE (`trigger_config.pausar_em_audio`) — a leitura dos
 * carimbos contra o `baseline.sql` de verdade. A régua pura está em
 * `pausa-por-audio.test.ts`; aqui se prova o que o SQL entrega a ela:
 *
 *  - o aviso de fora do horário e a resposta automática do app NÃO contam como
 *    resposta ao áudio (eram lidos como "já respondido", e a equipe ficava sem
 *    a passagem);
 *  - a saída que conta é a ANTERIOR à mensagem do turno: a bolha que um turno
 *    velho envia depois de o áudio chegar não respondeu a ele;
 *  - áudio antigo sem resposta não é deste turno: ligar a opção não passa a
 *    conversa por causa de áudio de meses atrás.
 */
const container = process.env.TEST_DB_CONTAINER;
if (!container) {
  throw new Error("TEST_DB_CONTAINER not set — rode via `pnpm test:db` (scripts/test-db.sh)");
}
const pool = new pg.Pool({
  connectionString: `postgresql://postgres:postgres@127.0.0.1:${Number(process.env.TEST_DB_PORT ?? 54329)}/postgres`,
  max: 2,
});

const ORG = "a0d10a0d-0000-4000-8000-000000000001";
const SESSAO = "a0d10a0d-0000-4000-8000-000000000002";
let CONTATO = "";
let CONVERSA = "";
let caso = 0;

const MINUTO = 60_000;

/** Grava uma mensagem `atrasoMs` antes de agora e devolve o id. */
async function mensagem(
  direction: "inbound" | "outbound",
  type: "text" | "audio",
  atrasoMs: number,
  metadata: object = {},
): Promise<string> {
  const id = crypto.randomUUID();
  await pool.query(
    `insert into messages (id, organization_id, conversation_id, channel_session_id, contact_id, type,
                           direction, status, body, media_url, media_mime, sent_via, sent_at, created_at, metadata)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, 'external_device',
             clock_timestamp() - $12 * interval '1 millisecond',
             clock_timestamp() - $12 * interval '1 millisecond', $13)`,
    [
      id,
      ORG,
      CONVERSA,
      SESSAO,
      CONTATO,
      type,
      direction,
      direction === "inbound" ? "delivered" : "sent",
      type === "text" ? "oi" : null,
      type === "audio" ? `https://cdn.example/${id}.ogg` : null,
      type === "audio" ? "audio/ogg" : null,
      atrasoMs,
      metadata,
    ],
  );
  return id;
}
const audio = (atrasoMs: number) => mensagem("inbound", "audio", atrasoMs);
const texto = (atrasoMs: number) => mensagem("inbound", "text", atrasoMs);
const saida = (atrasoMs: number, metadata: object = {}) => mensagem("outbound", "text", atrasoMs, metadata);

const pergunta = (gatilho: string) => temAudioSemResposta(pool as never, ORG, CONVERSA, gatilho);

beforeAll(async () => {
  await pool.query(
    `insert into organizations (id, slug, legal_name, display_name)
     values ($1, 'audio-do-turno', 'Audio', 'Audio') on conflict (id) do nothing`,
    [ORG],
  );
  await pool.query(
    `insert into channel_sessions (id, organization_id, waha_session_name, status, webhook_secret_encrypted)
     values ($1, $2, 'audio-do-turno', 'WORKING', '\\x00'::bytea) on conflict (id) do nothing`,
    [SESSAO, ORG],
  );
});

beforeEach(async () => {
  caso += 1;
  CONTATO = `a0d10a0d-0000-4000-8000-0000000001${String(caso).padStart(2, "0")}`;
  CONVERSA = `a0d10a0d-0000-4000-8000-0000000002${String(caso).padStart(2, "0")}`;
  await pool.query(
    "insert into contacts (id, organization_id, name, phone_number) values ($1, $2, 'Lead', $3)",
    [CONTATO, ORG, `+55119000002${String(caso).padStart(2, "0")}`],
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

describe("saída que não responde ao áudio", () => {
  it("aviso de fora do horário depois do áudio: o áudio segue sem resposta", async () => {
    const gatilho = await audio(10_000);
    await saida(5_000, { aviso_fora_do_horario: true });
    expect(await pergunta(gatilho)).toBe(true);
  });

  it("resposta automática do app depois do áudio: o áudio segue sem resposta", async () => {
    const gatilho = await audio(10_000);
    await saida(5_000, { resposta_automatica_do_app: true });
    expect(await pergunta(gatilho)).toBe(true);
  });

  it("CONTROLE: gente respondeu ao áudio e o cliente escreveu depois — nada a passar", async () => {
    await audio(3 * MINUTO);
    await saida(2 * MINUTO);
    const gatilho = await texto(1_000);
    expect(await pergunta(gatilho)).toBe(false);
  });
});

describe("a saída que conta é a anterior à mensagem do turno", () => {
  it("áudio entre duas bolhas de um turno velho: a segunda bolha não o respondeu", async () => {
    await saida(20_000);
    const gatilho = await audio(15_000);
    await saida(10_000);
    expect(await pergunta(gatilho)).toBe(true);
  });
});

describe("só o áudio deste turno pesa", () => {
  it("áudio de meses atrás sem resposta, texto hoje: não passa", async () => {
    await audio(90 * 24 * 60 * MINUTO);
    const gatilho = await texto(1_000);
    expect(await pergunta(gatilho)).toBe(false);
  });

  it("CONTROLE: áudio e texto na mesma rajada (o turno roda só no texto): passa", async () => {
    await audio(20_000);
    const gatilho = await texto(1_000);
    expect(await pergunta(gatilho)).toBe(true);
  });
});
