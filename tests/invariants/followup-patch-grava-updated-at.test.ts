import { afterAll, beforeEach, describe, expect, it } from "vitest";
import pg from "pg";

import type { EventRow } from "@/lib/event-log/dispatcher";
import { avancarEnrollmentAtivo } from "@/lib/followup/engine";
import { flowGraphSchema } from "@/lib/followup/graph-schema";
import { applyReactivityEvent, LIVE_STATUSES, type ReactivityAdminClient } from "@/lib/followup/reactivity";
import { createPgAdminClient } from "@/lib/followup/turn-bridge";
import { isolarFixtureDeFollowup } from "./followup-isolamento";
import { relogioAncoradoNoBanco } from "./followup-relogio";
import { criarOrigemDeFollowup } from "./followup-service-origin";

/**
 * `fn_followup_patch` grava o `updated_at` do passo (migration 1284, oficial #6568).
 *
 * O motor envia `updated_at` em todo patch, e a função o descartava: a coluna
 * ficava parada e `acordarPorInbound` (que a usa como início da espera) deixava
 * uma mensagem ANTERIOR à espera encerrá-la.
 *
 * A espera é estacionada por `avancarEnrollmentAtivo` + `createPgAdminClient` (o
 * caminho de produção SEM claim), e não por `runFollowupTick`: o claim já grava
 * `updated_at = now()` e esconderia o defeito.
 */
const container = process.env.TEST_DB_CONTAINER;
if (!container) throw new Error("TEST_DB_CONTAINER not set — rode via `pnpm test:db` (scripts/test-db.sh)");

const pool = new pg.Pool({
  connectionString: `postgresql://postgres:postgres@127.0.0.1:${Number(process.env.TEST_DB_PORT ?? 54329)}/postgres`,
  max: 4,
});

const ORG = "cccc1284-0000-4000-8000-000000000001";

afterAll(async () => {
  await pool.end();
});
beforeEach(async () => {
  await isolarFixtureDeFollowup(pool);
});

const reatividade: ReactivityAdminClient = {
  async loadConversationContactId() {
    return null;
  },
  async loadContactBlocked() {
    return false;
  },
  async loadLiveEnrollmentsForContact(orgId, contactId, statuses = LIVE_STATUSES) {
    const { rows } = await pool.query(
      `select e.id, e.status, e.current_node_id, e.steps_taken, e.pointer_id, e.updated_at, p.handoff_policy, p.trigger_config
         from followup_enrollments e join followup_flow_pointers p on p.id = e.pointer_id
        where e.organization_id = $1 and e.contact_id = $2 and e.status = any($3)`,
      [orgId, contactId, statuses],
    );
    return rows.map((r) => ({ ...r, updated_at: new Date(r.updated_at).toISOString() }));
  },
  async insertEnrollmentEvent(e) {
    const { rowCount } = await pool.query(
      `insert into followup_enrollment_events (organization_id, enrollment_id, node_id, event_type, payload, idempotency_key)
       values ($1, $2, $3, $4, $5, $6)
       on conflict (enrollment_id, idempotency_key) where idempotency_key is not null do nothing`,
      [e.organization_id, e.enrollment_id, e.node_id, e.event_type, e.payload, e.idempotency_key],
    );
    return { inserted: rowCount === 1 };
  },
  async updateEnrollment(id, orgId, patch) {
    const campos = Object.entries(patch).filter(([, v]) => v !== undefined);
    await pool.query(
      `update followup_enrollments set ${campos.map(([k], n) => `${k} = $${n + 3}`).join(", ")}
        where id = $1 and organization_id = $2`,
      [id, orgId, ...campos.map(([, v]) => v)],
    );
  },
  async agoraNoBanco() {
    const { rows } = await pool.query(`select public.fn_agora() as agora`);
    return new Date(rows[0].agora).toISOString();
  },
};

const GRAFO = flowGraphSchema.parse({
  nodes: [
    { id: "t1", type: "trigger", label: "Início", position: { x: 0, y: 0 }, config: {} },
    { id: "w1", type: "wait", label: "Espera", position: { x: 0, y: 0 }, config: { mode: "fixed", duration_ms: 10_800_000 } },
    { id: "e1", type: "end", label: "Fim", position: { x: 0, y: 0 }, config: { outcome: "converted" } },
  ],
  edges: [
    { id: "t1-w1", source: "t1", target: "w1", priority: 0, condition: { type: "always" } },
    { id: "w1-e1", source: "w1", target: "e1", priority: 0, condition: { type: "always" } },
  ],
});

/** Inscrição no nó de espera, criada há 60 s e ainda não estacionada. */
async function inscrever(): Promise<{ contato: string; id: string }> {
  await pool.query(
    `insert into organizations (id, slug, legal_name, display_name) values ($1, 'patch-1284', 'patch-1284', 'patch-1284')
     on conflict (id) do nothing`,
    [ORG],
  );
  const contato = (
    await pool.query(`insert into contacts (organization_id, display_name) values ($1, 'Contato 1284') returning id`, [ORG])
  ).rows[0].id as string;
  const versao = (
    await pool.query(`insert into followup_flow_versions (organization_id, graph) values ($1, $2) returning id`, [
      ORG,
      JSON.stringify(GRAFO),
    ])
  ).rows[0].id as string;
  const ponteiro = (
    await pool.query(
      `insert into followup_flow_pointers (organization_id, name, status, active_version_id, handoff_policy, trigger_config)
       values ($1, 'Fluxo 1284 ' || gen_random_uuid(), 'active', $2, 'pause', '{"kind":"manual"}') returning id`,
      [ORG, versao],
    )
  ).rows[0].id as string;
  const origem = await criarOrigemDeFollowup(pool, ORG, contato);
  const id = (
    await pool.query(
      `insert into followup_enrollments
         (organization_id, pointer_id, version_id, contact_id, current_node_id, status, next_eval_at, steps_taken,
          conversation_id, service_boundary, started_at, updated_at)
       values ($1, $2, $3, $4, 'w1', 'active', now() - interval '1 second', 0, $5, $6::jsonb,
               now() - interval '60 seconds', now() - interval '60 seconds')
       returning id`,
      [ORG, ponteiro, versao, contato, origem.conversation_id, JSON.stringify(origem)],
    )
  ).rows[0].id as string;
  return { contato, id };
}

async function linha(id: string) {
  const { rows } = await pool.query(
    `select status, current_node_id, steps_taken, revision, vars, next_eval_at, updated_at::text as updated_at
       from followup_enrollments where id = $1`,
    [id],
  );
  return rows[0]!;
}

async function estacionar(id: string): Promise<void> {
  const db = createPgAdminClient(pool);
  const enrollment = await db.loadEnrollmentById(ORG, id);
  await avancarEnrollmentAtivo({ db, clock: relogioAncoradoNoBanco(), enqueueJob: async () => {} }, enrollment!);
  expect(await linha(id)).toMatchObject({ status: "active", current_node_id: "w1", steps_taken: 1 });
}

const recebida = (contato: string, em: Date): EventRow => ({
  id: `${em.getTime()}-${Math.random()}`,
  organization_id: ORG,
  event_type: "message.received",
  entity_kind: "message",
  entity_id: null,
  payload: { contact_id: contato, sent_at: em.toISOString() },
  metadata: {},
  consumed_by: [],
  attempts: 0,
  created_at: em.toISOString(),
});

describe("a espera estacionada e a mensagem do contato", () => {
  it("mensagem ANTERIOR à espera não a encerra", async () => {
    const { contato, id } = await inscrever();
    await estacionar(id);
    const antes = await linha(id);

    // Chegou depois de a inscrição nascer e antes de a espera começar.
    const r = await applyReactivityEvent(reatividade, () => new Date(), recebida(contato, new Date(Date.now() - 30_000)));
    expect(r).toEqual({ matched: true, reacted: 0 });
    expect((await linha(id)).next_eval_at).toEqual(antes.next_eval_at);
  });

  it("controle: mensagem POSTERIOR à espera a encerra", async () => {
    const { contato, id } = await inscrever();
    await estacionar(id);
    const r = await applyReactivityEvent(reatividade, () => new Date(), recebida(contato, new Date(Date.now() + 1_000)));
    expect(r).toEqual({ matched: true, reacted: 1 });
    expect(new Date((await linha(id)).next_eval_at).getTime()).toBeLessThan(Date.now() + 60_000);
  });
});

describe("fn_followup_patch, chamada direto", () => {
  const patch = async (id: string, corpo: Record<string, unknown>) => {
    const { revision } = await linha(id);
    await pool.query(`select public.fn_followup_patch($1, $2, $3, $4::jsonb)`, [ORG, id, revision, JSON.stringify(corpo)]);
    return linha(id);
  };

  it("sem a chave, ou com ela nula, mantém o instante exato", async () => {
    const { id } = await inscrever();
    const { updated_at } = await linha(id);
    expect((await patch(id, { claimed_until: null })).updated_at).toBe(updated_at);
    expect((await patch(id, { updated_at: null })).updated_at).toBe(updated_at);
  });

  it("instante mais velho que o atual não volta a coluna no tempo; mais novo grava", async () => {
    const { id } = await inscrever();
    const { updated_at } = await linha(id);
    expect((await patch(id, { updated_at: "2020-01-01T00:00:00.000Z" })).updated_at).toBe(updated_at);

    const novo = new Date().toISOString();
    expect(new Date((await patch(id, { updated_at: novo })).updated_at).toISOString()).toBe(novo);
  });

  it("continua gravando `vars` e preservando-as quando o patch não as traz", async () => {
    const { id } = await inscrever();
    expect((await patch(id, { vars: { resposta: "azul" } })).vars).toEqual({ resposta: "azul" });
    expect((await patch(id, { updated_at: new Date().toISOString() })).vars).toEqual({ resposta: "azul" });
  });
});
