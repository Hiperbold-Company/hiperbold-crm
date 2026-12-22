/**
 * O vigia que reenvia as mensagens paradas relê, na própria trava, o que mudou
 * enquanto elas esperavam: contato bloqueado, pessoa que assumiu, horário do canal.
 * E desiste do que o provedor recusa sempre. Banco real, provedor falso.
 */
import http from "node:http";
import { randomUUID } from "node:crypto";
import pg from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { redriveQueued } from "@/lib/agent-engine/edge/crm/session-reconciler";
import { createLogger } from "@/lib/agent-engine/obs/logger";
import { GOV_AGENT_A, GOV_AGENT_B, GOV_ORG, seedGov } from "./gov-helpers";

const pool = new pg.Pool({
  connectionString: `postgresql://postgres:postgres@127.0.0.1:${process.env.TEST_DB_PORT ?? 54329}/postgres`,
  max: 2,
});
const MEIO_DIA = new Date("2026-12-21T15:00:00Z"); // 12h em Brasília
const MADRUGADA = new Date("2026-12-22T05:00:00Z"); // 2h

let provedor: http.Server;
let porta = 0;
let responder: (texto: string) => number = () => 201;
const pedidos: string[] = [];

beforeAll(async () => {
  seedGov();
  provedor = http.createServer((req, res) => {
    let corpo = "";
    req.on("data", (c) => (corpo += c));
    req.on("end", () => {
      const { text } = JSON.parse(corpo) as { text: string };
      pedidos.push(text);
      const status = responder(text);
      res.writeHead(status, { "content-type": "application/json" });
      res.end(status < 300 ? JSON.stringify({ id: { id: `3EB0${randomUUID()}` } }) : "{}");
    });
  });
  await new Promise<void>((ok) => provedor.listen(0, "127.0.0.1", ok));
  porta = (provedor.address() as { port: number }).port;
});
afterAll(async () => {
  await new Promise<void>((ok) => provedor.close(() => ok()));
  await pool.end();
});
beforeEach(async () => {
  await pool.query("delete from messages where status = 'queued'");
  await pool.query("delete from agent_inbox_items where organization_id = $1", [GOV_ORG]);
  pedidos.length = 0;
  responder = () => 201;
});

const rodada = (agora = MEIO_DIA, lote = 10) =>
  redriveQueued(
    pool,
    {
      wahaBaseUrl: `http://127.0.0.1:${porta}`, wahaApiKey: "k", intervalMs: 1000,
      redriveMinAgeMs: 0, redriveBatchSize: lote, redriveSpacingMs: 0, agora: () => agora,
    },
    createLogger(),
  );

async function canal(): Promise<string> {
  const id = randomUUID();
  await pool.query(
    `insert into channel_sessions (id, organization_id, waha_session_name, status, webhook_secret_encrypted)
     values ($1, $2, $3, 'WORKING', '\\x00'::bytea)`,
    [id, GOV_ORG, `vigia-${id}`],
  );
  return id;
}

interface Presa { id: string; conversa: string; contato: string; sessao: string }

/** Uma mensagem automática que espera a conexão desde `minutos` atrás. */
async function presa(
  corpo: string,
  opcoes: { sessao?: string; minutos?: number; emNomeDe?: string; via?: string } = {},
): Promise<Presa> {
  const sessao = opcoes.sessao ?? (await canal());
  const [id, conversa, contato] = [randomUUID(), randomUUID(), randomUUID()];
  await pool.query("insert into contacts (id, organization_id, name, phone_number) values ($1, $2, 'Contato', $3)", [
    contato, GOV_ORG, `+55119${String(Math.floor(Math.random() * 1e8)).padStart(8, "0")}`,
  ]);
  await pool.query(
    `insert into conversations (id, organization_id, contact_id, channel_session_id, status, is_group)
     values ($1, $2, $3, $4, 'open', false)`,
    [conversa, GOV_ORG, contato, sessao],
  );
  await pool.query(
    `insert into messages (id, organization_id, conversation_id, channel_session_id, contact_id, type, direction,
                           status, body, sent_via, sent_at, created_at, metadata, sent_on_behalf_of_user_id)
     values ($1, $2, $3, $4, $5, 'text', 'outbound', 'queued', $6, $7, now(),
             now() - make_interval(mins => $8), '{"queued_reason":"channel_session_not_working"}', $9)`,
    [id, GOV_ORG, conversa, sessao, contato, corpo, opcoes.via ?? "ai", opcoes.minutos ?? 10, opcoes.emNomeDe ?? null],
  );
  return { id, conversa, contato, sessao };
}

/** Quem enfileirou: o turno (`kind`) que pediu este envio, pela linha do ledger. */
async function doTurno(m: Presa, kind: string): Promise<string> {
  const job = randomUUID();
  await pool.query(
    "insert into job_queue (id, organization_id, contact_id, kind, status) values ($1, $2, $3, $4, 'done')",
    [job, GOV_ORG, m.contato, kind],
  );
  await pool.query(
    `insert into send_ledger (id, organization_id, contact_id, job_id, seq, body_hash, status, crm_message_id)
     values ($1, $2, $3, $4, 1, 'x', 'queued', $1)`,
    [m.id, GOV_ORG, m.contato, job],
  );
  return job;
}

/** A conversa ganha dono, com o fato de atribuição que o produto grava. */
async function atribuir(m: Presa, reason: string, minutos: number, job: string | null = null): Promise<void> {
  await pool.query(
    "update conversations set assigned_to_user_id = $2, assignee_kind = 'user', assigned_at = now() where id = $1",
    [m.conversa, GOV_AGENT_A],
  );
  await pool.query(
    `insert into conversation_assignment_events
       (organization_id, conversation_id, to_user_id, changed_by, reason, created_at, source_job_id)
     values ($1, $2, $3, $3, $4, now() - make_interval(mins => $5), $6)`,
    [GOV_ORG, m.conversa, GOV_AGENT_A, reason, minutos, job],
  );
}

async function linha(m: Presa) {
  const { rows } = await pool.query<{ status: string; error_code: string | null; metadata: Record<string, unknown> }>(
    "select status, error_code, metadata from messages where id = $1",
    [m.id],
  );
  return rows[0]!;
}

describe("o que mudou enquanto a mensagem esperava", () => {
  it("contato bloqueado: não sai, e termina em falha com motivo", async () => {
    const m = await presa("bloqueado");
    await pool.query("update contacts set is_blocked = true where id = $1", [m.contato]);
    await rodada();
    expect(pedidos).toEqual([]);
    expect(await linha(m)).toMatchObject({ status: "failed", error_code: "contato_bloqueado" });
  });

  it.each(["claim", "transfer"])("pessoa assumiu (%s) depois: não sai, e termina em falha com motivo", async (reason) => {
    const m = await presa("assumida");
    await atribuir(m, reason, 5);
    await rodada();
    expect(pedidos).toEqual([]);
    expect(await linha(m)).toMatchObject({ status: "failed", error_code: "pessoa_assumiu_a_conversa" });
  });

  it("CONTROLE: assumida antes, distribuída pelo rodízio ou transferida pelo próprio turno, sai", async () => {
    const antes = await presa("assumida antes");
    await atribuir(antes, "claim", 30);
    const rodizio = await presa("rodizio");
    await atribuir(rodizio, "routing", 5);
    const propria = await presa("transferencia do agente");
    await atribuir(propria, "transfer", 5, await doTurno(propria, "inbound_turn"));
    await rodada();
    expect(pedidos.sort()).toEqual(["assumida antes", "rodizio", "transferencia do agente"]);
  });

  it("mensagem escrita por pessoa da equipe não é barrada pela posse nem pelo horário", async () => {
    const m = await presa("de pessoa", { emNomeDe: GOV_AGENT_B });
    await atribuir(m, "claim", 5);
    await rodada(MADRUGADA);
    expect(pedidos).toEqual(["de pessoa"]);
  });
});

describe("horário de envio do canal", () => {
  it("fora dele a mensagem segue na fila, e sai na primeira rodada dentro dele", async () => {
    const m = await presa("espera o horário");
    await rodada(MADRUGADA);
    expect(pedidos).toEqual([]);
    expect(await linha(m)).toMatchObject({
      status: "queued",
      metadata: { queued_reason: "channel_session_not_working", aguarda_janela_ate: "2026-12-22T10:00:00.000Z" },
    });
    await rodada(MEIO_DIA);
    expect(pedidos).toEqual(["espera o horário"]);
    expect((await linha(m)).status).toBe("sent");
  });

  it("resposta a quem escreveu usa a janela de resposta; o resto, a de disparo", async () => {
    const sessao = await canal();
    await pool.query(
      `insert into channel_knobs (organization_id, channel_session_id, window_start_hour, window_end_hour,
                                  resposta_start_hour, resposta_end_hour, timezone)
       values ($1, $2, 8, 18, 0, 24, 'America/Sao_Paulo')`,
      [GOV_ORG, sessao],
    );
    const resposta = await presa("resposta", { sessao });
    await doTurno(resposta, "inbound_turn");
    const lembrete = await presa("lembrete", { sessao });
    await doTurno(lembrete, "followup_turn");
    await rodada(MADRUGADA);
    expect(pedidos).toEqual(["resposta"]);
    expect((await linha(lembrete)).status).toBe("queued");
  });

  it("canal fora do horário não toma o lote de outro canal", async () => {
    const fechado = await canal();
    await pool.query(
      `insert into channel_knobs (organization_id, channel_session_id, window_start_hour, window_end_hour, timezone)
       values ($1, $2, 14, 18, 'America/Sao_Paulo')`,
      [GOV_ORG, fechado],
    );
    for (let i = 0; i < 3; i++) await presa(`fechado ${i}`, { sessao: fechado, minutos: 60 });
    await presa("aberto", { minutos: 5 });
    await rodada(MEIO_DIA, 2);
    expect(pedidos).toEqual(["aberto"]);
  });
});

describe("recusa do provedor", () => {
  const avisos = async () =>
    (await pool.query("select title, ref_id from agent_inbox_items where organization_id = $1 and kind = 'message_send_stuck'", [GOV_ORG])).rows;

  it("erro 500 três vezes: falha com aviso na Central, e não tenta a quarta", async () => {
    responder = () => 500;
    const m = await presa("recusada");
    await rodada();
    expect(await linha(m)).toMatchObject({ status: "queued", metadata: { tentativas_de_reenvio: 1 } });
    for (let i = 0; i < 4; i++) await rodada();
    expect(pedidos).toHaveLength(3);
    expect(await linha(m)).toMatchObject({ status: "failed", error_code: "waha_error" });
    expect(await avisos()).toEqual([
      { title: "Uma resposta ficou presa e não chegou ao cliente", ref_id: m.conversa },
    ]);
  });

  it("erro 400 é definitivo: falha na primeira", async () => {
    responder = () => 400;
    const m = await presa("inválida");
    await rodada();
    await rodada();
    expect(pedidos).toHaveLength(1);
    expect((await linha(m)).status).toBe("failed");
    expect(await avisos()).toHaveLength(1);
  });

  it("a que falha não segura as novas, mesmo com lote de uma", async () => {
    responder = (texto) => (texto === "ruim" ? 500 : 201);
    const sessao = await canal();
    await presa("ruim", { sessao, minutos: 60 });
    await rodada(MEIO_DIA, 1);
    await presa("nova", { sessao, minutos: 1 });
    await rodada(MEIO_DIA, 1);
    expect(pedidos).toEqual(["ruim", "nova"]);
  });
});
