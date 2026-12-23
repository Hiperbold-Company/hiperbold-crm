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
import { ATOR_DO_AVISO } from "@/lib/ai/handoff/ator-do-aviso";
import { esperaTemDono } from "@/lib/messaging/linha-em-espera";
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
      if (status === 0) return void req.socket.destroy();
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
async function doTurno(m: Presa, kind: string, seq = 1, status = "done"): Promise<string> {
  const job = randomUUID();
  await pool.query(
    "insert into job_queue (id, organization_id, contact_id, kind, status) values ($1, $2, $3, $4, $5)",
    [job, GOV_ORG, m.contato, kind, status],
  );
  await pool.query(
    `insert into send_ledger (id, organization_id, contact_id, job_id, seq, body_hash, status, crm_message_id)
     values ($1, $2, $3, $4, $5, 'x', 'queued', $1)`,
    [m.id, GOV_ORG, m.contato, job, seq],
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

describe("a IA foi calada enquanto a mensagem esperava", () => {
  /** O que `performHumanHandoff` grava, `minutos` atrás. */
  async function passagem(m: Presa, minutos: number): Promise<void> {
    await pool.query("update contacts set force_human = true where id = $1", [m.contato]);
    await pool.query(
      `update conversations set bot_silenced_until = 'infinity', last_handoff_at = now() - make_interval(mins => $2) where id = $1`,
      [m.conversa, minutos],
    );
  }

  /** Saída feita fora do CRM: a pausa que ela gravou (com o carimbo) já venceu. */
  async function falaDoCelular(m: Presa, metadata: Record<string, string>): Promise<void> {
    await pool.query("update conversations set bot_silenced_until = now() - interval '1 minute', last_handoff_at = now() where id = $1", [m.conversa]);
    await pool.query(
      `insert into messages (organization_id, conversation_id, channel_session_id, contact_id, type, direction, status, body, sent_via, metadata, sent_at)
       values ($1, $2, $3, $4, 'text', 'outbound', 'sent', 'oi, sou eu', 'external_device', $5, now())`,
      [GOV_ORG, m.conversa, m.sessao, m.contato, JSON.stringify(metadata)],
    );
  }

  it("passagem para humano depois dela, sem dono: não sai, e termina em falha com motivo", async () => {
    const m = await presa("resposta da IA");
    await doTurno(m, "inbound_turn");
    await passagem(m, 5);
    await rodada();
    expect(pedidos).toEqual([]);
    expect(await linha(m)).toMatchObject({ status: "failed", error_code: "pessoa_assumiu_a_conversa" });
  });

  it("IA pausada por uma pessoa depois dela: não sai. Pausada antes: sai", async () => {
    const depois = await presa("escrita antes da pausa");
    await doTurno(depois, "inbound_turn");
    await pool.query("update conversations set bot_silenced_until = 'infinity', bot_paused_at = now() where id = $1", [depois.conversa]);
    const antes = await presa("escrita depois da pausa");
    await doTurno(antes, "inbound_turn");
    // O gatilho carimba sempre agora: a pausa de 30 minutos atrás é gravada sem ele.
    const c = await pool.connect();
    try {
      await c.query("begin");
      await c.query("set local session_replication_role = replica");
      await c.query(
        "update conversations set bot_silenced_until = 'infinity', bot_paused_at = now() - interval '30 minutes' where id = $1",
        [antes.conversa],
      );
      await c.query("commit");
    } finally {
      c.release();
    }
    await rodada();
    expect(pedidos).toEqual(["escrita depois da pausa"]);
    expect(await linha(depois)).toMatchObject({ status: "failed", error_code: "pessoa_assumiu_a_conversa" });
  });

  it("contato marcado como sempre atendimento humano: não sai", async () => {
    const m = await presa("resposta da IA");
    await pool.query("update contacts set ai_opt_out = true where id = $1", [m.contato]);
    await rodada();
    expect(pedidos).toEqual([]);
    expect((await linha(m)).status).toBe("failed");
  });

  it("silêncio sem passagem: a fala da pessoa depois dela é o instante", async () => {
    const m = await presa("resposta da IA");
    await pool.query("update conversations set bot_silenced_until = 'infinity' where id = $1", [m.conversa]);
    await pool.query(
      `insert into messages (organization_id, conversation_id, channel_session_id, contact_id, type, direction, status, body, sent_via, sent_by_user_id, sent_at)
       values ($1, $2, $3, $4, 'text', 'outbound', 'sent', 'oi, sou eu', 'user', $5, now())`,
      [GOV_ORG, m.conversa, m.sessao, m.contato, GOV_AGENT_A],
    );
    await rodada();
    expect(pedidos).toEqual([]);
    expect((await linha(m)).status).toBe("failed");
  });

  it("pessoa respondeu pelo celular e o silêncio já venceu: a resposta velha não sai", async () => {
    const m = await presa("resposta da IA");
    await falaDoCelular(m, {});
    await rodada();
    expect(pedidos).toEqual([]);
    expect((await linha(m)).status).toBe("failed");
  });

  it("CONTROLE: o eco da própria mensagem não grava pausa, e a mensagem sai", async () => {
    const m = await presa("resposta da IA");
    await falaDoCelular(m, {});
    await pool.query("update conversations set last_handoff_at = null where id = $1", [m.conversa]);
    await rodada();
    expect(pedidos).toHaveLength(1);
  });

  it("CONTROLE: saudação automática do aplicativo não é pessoa, e a resposta sai", async () => {
    const m = await presa("resposta da IA");
    await falaDoCelular(m, { resposta_automatica_do_app: "true" });
    await rodada();
    expect(pedidos).toHaveLength(1);
  });

  it("CONTROLE: a despedida da própria passagem sai, pelo turno e pelo CRM", async () => {
    const turno = await presa("despedida do turno");
    await doTurno(turno, "inbound_turn", 0);
    await passagem(turno, 5);
    const crm = await presa("despedida do CRM");
    await pool.query(`update messages set metadata = metadata || jsonb_build_object('ai_actor_id', $2::text) where id = $1`, [crm.id, ATOR_DO_AVISO]);
    await passagem(crm, 5);
    await rodada();
    expect(pedidos.sort()).toEqual(["despedida do CRM", "despedida do turno"]);
  });

  it("CONTROLE: passagem anterior a ela, texto de pessoa, resposta aprovada e automação saem", async () => {
    const anterior = await presa("passagem antes");
    await passagem(anterior, 30);
    const pessoa = await presa("de pessoa", { emNomeDe: GOV_AGENT_B });
    await passagem(pessoa, 5);
    const aprovada = await presa("aprovada");
    await doTurno(aprovada, "approved_reply");
    await passagem(aprovada, 5);
    const automacao = await presa("automação", { via: "automation" });
    await passagem(automacao, 5);
    await rodada();
    expect(pedidos.sort()).toEqual(["aprovada", "automação", "de pessoa", "passagem antes"]);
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

  it("duas conversas recusadas na mesma rodada: um aviso para cada", async () => {
    responder = () => 400;
    const [a, b] = [await presa("uma"), await presa("outra")];
    await rodada();
    expect((await avisos()).map((x) => x.ref_id).sort()).toEqual([a.conversa, b.conversa].sort());
  });

  it.each([
    ["502", () => 502],
    ["504", () => 504],
    ["conexão cortada", () => 0],
  ])("sem resposta (%s), mesmo com mais de 24 h: avisa uma vez, não reenvia, e o aviso de espera não a repete", async (_nome, status) => {
    responder = status;
    const m = await presa("pode ter saído", { minutos: 60 * 30 });
    for (let i = 0; i < 3; i++) await rodada();
    expect(pedidos).toHaveLength(1);
    expect(await avisos()).toEqual([{ title: "Uma resposta ficou presa e não chegou ao cliente", ref_id: m.conversa }]);
    const fim = await linha(m);
    expect(fim.status).toBe("queued");
    expect(esperaTemDono(fim.metadata)).toBe(true);
  });
});

describe("a que o vigia não tem como mandar", () => {
  const avisos = async () =>
    (await pool.query("select ref_id from agent_inbox_items where organization_id = $1 and kind = 'message_send_stuck'", [GOV_ORG])).rows.map((r) => r.ref_id);

  it("sem corpo ou sem destino: não segura as outras, termina em falha e avisa", async () => {
    const sessao = await canal();
    const semCorpo = await presa("x", { sessao, minutos: 90 });
    await pool.query("update messages set body = null, type = 'image' where id = $1", [semCorpo.id]);
    const semDestino = await presa("sem destino", { sessao, minutos: 60 });
    await pool.query("update contacts set phone_number = null where id = $1", [semDestino.contato]);
    await presa("nova", { sessao, minutos: 1 });
    await rodada(MEIO_DIA, 1);
    expect(pedidos).toEqual(["nova"]);
    await rodada(MEIO_DIA, 1);
    expect(await linha(semCorpo)).toMatchObject({ status: "failed", error_code: "storage_sign_failed" });
    expect(await linha(semDestino)).toMatchObject({ status: "failed", error_code: "missing_phone_number" });
    expect((await avisos()).sort()).toEqual([semCorpo.conversa, semDestino.conversa].sort());
  });

  it("CONTROLE: contato sem telefone, com outro endereço do WhatsApp, e grupo saem", async () => {
    // `wa_lid` e `wa_identity` são colunas geradas a partir do `waha_lid` da origem.
    const lid = await presa("só lid");
    await pool.query(
      "update contacts set phone_number = null, source_metadata = jsonb_build_object('waha_lid', $2::text) where id = $1",
      [lid.contato, String(Date.now())],
    );
    const grupo = await presa("grupo");
    await pool.query("update contacts set phone_number = null where id = $1", [grupo.contato]);
    await pool.query("update conversations set is_group = true, group_chat_id = $2 where id = $1", [grupo.conversa, `${Date.now()}@g.us`]);
    await rodada();
    expect(pedidos.sort()).toEqual(["grupo", "só lid"]);
  });

  it("CONTROLE: arquivo cujo job ainda vai repetir o envio fica para ele", async () => {
    const m = await presa("x");
    await pool.query("update messages set body = null, type = 'image' where id = $1", [m.id]);
    await doTurno(m, "inbound_turn", 1, "pending");
    await rodada();
    expect((await linha(m)).status).toBe("queued");
    expect(await avisos()).toEqual([]);
  });
});
