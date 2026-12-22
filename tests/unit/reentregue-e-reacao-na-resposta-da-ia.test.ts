import type pg from "pg";
import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  respostaFicouObsoleta,
  ultimaInboundJaRespondida,
} from "@/lib/agent-engine/agent/turno-ja-respondido";
import { ATRASO_MAXIMO_DA_REENTREGUE_MS, drainTick } from "@/lib/agent-engine/edge/crm/drain";

/**
 * Quais mensagens do cliente ganham turno da IA, e quantas respostas saem, quando
 * uma mensagem é REENTREGUE com atraso (`sent_at` antigo, `created_at` de agora)
 * ou quando o cliente REAGE.
 *
 * As três consultas de produção rodam de verdade, num SQLite em memória: só o que
 * é grafia do Postgres (casts e `now() - interval`) é traduzido. O mesmo caminho
 * contra o Postgres está em `tests/invariants/resposta-descartada-tem-quem-responda.test.ts`.
 */
// O Vite não resolve `node:sqlite` por import; o Node resolve.
const { DatabaseSync } = process.getBuiltinModule("node:sqlite");

const ORG = "org1";
const CONV = "11111111-1111-4111-8111-111111111111";
const CONTATO = "22222222-2222-4222-8222-222222222222";
const SESSAO = "33333333-3333-4333-8333-333333333333";
/** `T(n)`: n segundos depois das 10h. */
const T = (s: number) => new Date(Date.UTC(2026, 11, 21, 10, 0, s)).toISOString();
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

let db: InstanceType<typeof DatabaseSync>;
let agora = T(60);

function rodar(sql: string, params: unknown[]) {
  const traduzida = sql
    .replace(/d\.created_at - \(\$4 \* interval '1 millisecond'\)/g, () =>
      `strftime('%Y-%m-%dT%H:%M:%fZ', d.created_at, '-${Number(params[3]) / 1000} seconds')`)
    .replace(/now\(\) - \(\$4 \* interval '1 millisecond'\)/g, () =>
      `'${new Date(Date.parse(agora) - Number(params[3])).toISOString()}'`)
    .replace(/::(timestamptz|text)/g, "");
  const usados = Object.fromEntries(
    params.map((p, i) => [`$${i + 1}`, p] as const).filter(([k]) => traduzida.includes(k)),
  ) as Record<string, string | number | null>;
  return db.prepare(traduzida).all(usados) as Array<Record<string, unknown>>;
}

const regua = {
  query: async (sql: string, params: unknown[]) => ({
    rows: rodar(sql, params).map((l) => Object.fromEntries(Object.entries(l).map(([k, v]) => [k, v === 1]))),
  }),
} as unknown as pg.Pool;

beforeEach(() => {
  agora = T(60);
  db = new DatabaseSync(":memory:");
  db.exec(`
    create table messages (id text, organization_id text, conversation_id text, direction text,
      type text, sent_at text, created_at text, metadata text default '{}');
    create table conversations (id text, organization_id text, metadata text default '{}');
    create table job_queue (id text, organization_id text, kind text, payload text);
    create table send_ledger (organization_id text, contact_id text, job_id text, status text, crm_message_id text);
    insert into conversations (id, organization_id) values ('${CONV}', '${ORG}');`);
});

/** `chegou` = `created_at` (quando entrou no CRM); `enviada` = `sent_at` (relógio do aparelho). */
function mensagem(n: number, chegou: number, enviada = chegou, type = "text", direction = "inbound") {
  db.prepare("insert into messages values (?,?,?,?,?,?,?,'{}')")
    .run(id(n), ORG, CONV, direction, type, T(enviada), T(chegou));
  return id(n);
}

/** Um turno que leu a conversa até `viu`; com `respondeuEm`, enviou a resposta. */
function turno(job: string, viu: number, respondeuEm?: number) {
  db.prepare("insert into job_queue values (?,?,'inbound_turn',?)")
    .run(job, ORG, JSON.stringify({ ultima_inbound_vista_em: T(viu) }));
  if (respondeuEm === undefined) return;
  const saida = mensagem(900 + respondeuEm, respondeuEm, respondeuEm, "text", "outbound");
  db.prepare("insert into send_ledger values (?,?,?,'accepted',?)").run(ORG, CONTATO, job, saida);
}

const jaRespondida = (jobId: string) =>
  ultimaInboundJaRespondida(regua, { organizationId: ORG, contactId: CONTATO, conversationId: CONV, jobId });
const obsoleta = (jobId: string) =>
  respostaFicouObsoleta(regua, { organizationId: ORG, conversationId: CONV, jobId }, 120_000);

/** Passa os eventos destas mensagens pelo drain real; devolve as que ganharam turno. */
async function ganhamTurno(...ids: string[]): Promise<string[]> {
  const comTurno: string[] = [];
  const query = async (sql: string, params: unknown[] = []) => {
    if (sql.includes("returning e.id")) {
      return {
        rows: ids.map((m) => ({
          id: `evento-${m}`, organization_id: ORG, attempts: 1, created_at: new Date().toISOString(),
          payload: { conversation_id: CONV, contact_id: CONTATO, channel_session_id: SESSAO, inbound_message_id: m },
        })),
      };
    }
    if (sql.includes("ai_dispatch_mode")) return { rows: [{ mode: null, status: "active" }] };
    if (sql.includes("is_group")) return { rows: [{ is_group: false }] };
    if (sql.includes("tem_agente")) return { rows: [{ tem_agente: true, tem_roteador: false }] };
    if (/^\s*select id from messages/.test(sql)) return { rows: rodar(sql, params) };
    if (sql.includes("insert into job_queue")) {
      const alvo = (params[4] as { inbound_message_id: string }).inbound_message_id;
      comTurno.push(alvo);
      return { rows: [{ id: `job-${alvo}` }] };
    }
    return { rows: [] };
  };
  const log = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
  await drainTick(
    { query } as unknown as pg.Pool,
    { batchSize: 10, intervalMs: 0, idleIntervalMs: 0, debounceMs: 0, reapTimeoutMs: 60_000 },
    log as never,
  );
  expect(log.error).not.toHaveBeenCalled();
  return comTurno;
}

describe("mensagem reentregue com atraso", () => {
  it("chega depois de a mais nova já ter sido respondida: ganha turno, e a régua o deixa responder", async () => {
    mensagem(2, 13);
    turno("job-2", 13, 15);
    const reentregue = mensagem(1, 20, 10);
    expect(await ganhamTurno(reentregue)).toEqual([reentregue]);
    expect(await jaRespondida(`job-${reentregue}`)).toBe(false);
  });

  it("chegou antes da leitura do turno que respondeu: o segundo turno se cala, sem resposta em dobro", async () => {
    const nova = mensagem(2, 13);
    const reentregue = mensagem(1, 14, 10);
    expect(await ganhamTurno(nova, reentregue)).toEqual([nova, reentregue]);
    turno(`job-${nova}`, 14, 18);
    expect(await jaRespondida(`job-${reentregue}`)).toBe(true);
  });

  it("com mensagem ainda mais nova chegando depois dela, continua superada", async () => {
    const reentregue = mensagem(1, 20, 10);
    const nova = mensagem(3, 25);
    expect(await ganhamTurno(reentregue, nova)).toEqual([nova]);
  });
});

describe("teto do atraso da reentregue (10 minutos)", () => {
  const LIMITE = ATRASO_MAXIMO_DA_REENTREGUE_MS / 1000;
  it.each([
    ["5 minutos", 300, true],
    ["exatos 10 minutos", LIMITE, true],
    ["10 minutos e 1 segundo", LIMITE + 1, false],
    ["2 horas", 7200, false],
  ])("atraso de %s, com outra mais nova já na conversa", async (_nome, atraso, responde) => {
    mensagem(2, 9_000, 8_990);
    const reentregue = mensagem(1, 9_010, 9_010 - atraso);
    expect(await ganhamTurno(reentregue)).toEqual(responde ? [reentregue] : []);
  });

  it("atraso de 2 horas sem outra mais nova: responde", async () => {
    const so = mensagem(1, 9_000, 1_800);
    expect(await ganhamTurno(so)).toEqual([so]);
  });

  it("atraso de 2 horas e só uma reação mais nova: responde", async () => {
    const atrasada = mensagem(1, 9_000, 1_800);
    mensagem(2, 9_005, 9_005, "reaction");
    expect(await ganhamTurno(atrasada)).toEqual([atrasada]);
  });
});

describe("rajada normal: um turno só, o da última", () => {
  it("mensagens seguidas", async () => {
    const ids = [mensagem(1, 10), mensagem(2, 12), mensagem(3, 14)];
    expect(await ganhamTurno(...ids)).toEqual([ids[2]]);
  });

  it("mesmo horário do aparelho: vale a que chegou por último, e não o id", async () => {
    const primeira = mensagem(9, 10, 10);
    const segunda = mensagem(1, 11, 10);
    expect(await ganhamTurno(primeira, segunda)).toEqual([segunda]);
  });

  it("mesmo horário de chegada também: exatamente uma", async () => {
    const ids = [mensagem(1, 10), mensagem(2, 10)];
    expect(await ganhamTurno(...ids)).toEqual([ids[1]]);
  });
});

describe("reação do cliente", () => {
  it("logo depois da pergunta não faz a pergunta ser pulada", async () => {
    const pergunta = mensagem(1, 10);
    mensagem(2, 12, 12, "reaction");
    expect(await ganhamTurno(pergunta)).toEqual([pergunta]);
  });

  it("à resposta da IA não faz a mesma pergunta ser respondida de novo", async () => {
    mensagem(1, 10);
    turno("job-1", 10, 15);
    mensagem(2, 20, 20, "reaction");
    expect(await jaRespondida("job-atrasado")).toBe(true);
  });

  it("durante o turno não descarta a resposta; texto novo descarta, com ou sem reação depois", async () => {
    mensagem(1, 10);
    turno("job-1", 10);
    mensagem(2, 12, 12, "reaction");
    expect(await obsoleta("job-1")).toBe(false);
    const nova = mensagem(3, 14);
    mensagem(4, 16, 16, "reaction");
    expect(await obsoleta("job-1")).toBe(true);
    // Só pode descartar porque o texto novo tem turno próprio.
    expect(await ganhamTurno(nova)).toEqual([nova]);
  });
});
