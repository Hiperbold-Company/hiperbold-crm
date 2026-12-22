/**
 * O pedido de exclusão em revisão (`pending_review`): a retentativa tenta de novo
 * o contato que falhou, a pessoa o reprocessa pela rota de aprovação, e a guarda
 * de estado e tentativas impede que uma execução atrasada reabra um pedido que
 * outra já mudou.
 *
 * Worker, rota, cascata e banco são os reais (baseline efêmero); o
 * `pgComoSupabase` troca só o transporte.
 */
import { randomUUID } from "node:crypto";
import { NextRequest } from "next/server";
import pg from "pg";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import { pgComoSupabase } from "../pg-como-supabase";

const RANK = { viewer: 1, agent: 2, manager: 3, admin: 4 } as const;
type Papel = keyof typeof RANK;

const h = vi.hoisted(() => ({
  audit: [] as Array<{ action: string; organizationId?: string; metadata?: Record<string, unknown> }>,
  orgAtual: "",
  papel: "admin" as "viewer" | "agent" | "manager" | "admin",
  /** Roda depois de cada leitura do pedido pelo worker: a janela entre a leitura e o claim. */
  depoisDeLer: null as null | (() => Promise<void>),
}));

vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => database }));
vi.mock("@/lib/lgpd/repository", async (orig) => {
  const real = await orig<typeof import("@/lib/lgpd/repository")>();
  return {
    ...real,
    findLgpdRequest: vi.fn(async (...args: Parameters<typeof real.findLgpdRequest>) => {
      const lido = await real.findLgpdRequest(...args);
      const gancho = h.depoisDeLer;
      h.depoisDeLer = null;
      if (gancho) await gancho();
      return lido;
    }),
  };
});
vi.mock("@/lib/audit", () => ({
  audit: vi.fn(async (a: { action: string; metadata?: Record<string, unknown> }) => {
    h.audit.push(a);
  }),
}));
vi.mock("@/lib/logger", () => ({ logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn() } }));
vi.mock("@sentry/nextjs", () => ({ captureMessage: vi.fn() }));
vi.mock("@/lib/impersonate/support", () => ({ requireSupportWrite: vi.fn(async () => null) }));
vi.mock("@/lib/auth/require-role", async () => {
  const { fail } = await import("@/lib/api/wrappers");
  return {
    requireRole: vi.fn(async (minimo: Papel) =>
      RANK[h.papel] >= RANK[minimo]
        ? {
            ok: true,
            user: { id: "u1", email: "ana@loja.test", full_name: "Ana", idioma: "pt-BR" },
            org: { orgId: h.orgAtual, role: h.papel },
          }
        : { ok: false, response: fail("forbidden", "Sem permissão.", 403) },
    ),
  };
});

if (!process.env.TEST_DB_CONTAINER) throw new Error("rode via pnpm test:db");
const pool = new pg.Pool({
  host: "127.0.0.1",
  port: Number(process.env.TEST_DB_PORT ?? 54329),
  user: "postgres",
  password: "postgres",
  database: "postgres",
  max: 4,
});
const database = pgComoSupabase(pool);

import type { EventRow } from "@/lib/event-log/dispatcher";
import { POST as aprovar } from "@/app/api/v1/lgpd/requests/[id]/approve/route";
import { processLgpdRedact } from "@/workers/lgpd-redact-worker";

const ORG = "12950000-0000-4000-8000-0000000000a1";
const ORGS = [ORG];

async function contato(campos: { source?: string; criadoEm?: string } = {}): Promise<string> {
  const id = randomUUID();
  await pool.query(
    `insert into contacts(id, organization_id, name, display_name, source, created_at)
     values ($1, $2, 'Titular', 'Titular', $3, coalesce($4::timestamptz, now() - interval '1 day'))`,
    [id, ORG, campos.source ?? "nuvemshop", campos.criadoEm ?? null],
  );
  return id;
}

async function pedidoDaLoja(campos: { status?: string; attempts?: number; motivo?: string } = {}): Promise<string> {
  const id = randomUUID();
  await pool.query(
    `insert into lgpd_requests
       (id, organization_id, request_type, source, status, attempts, error_message, received_at, due_at,
        request_payload, scope)
     values ($1, $2, 'store_redact', 'nuvemshop', $3, $4, $5, now(), now() + interval '15 days',
             '{"store_id":"77"}'::jsonb, 'tenant')`,
    [id, ORG, campos.status ?? "received", campos.attempts ?? 0, campos.motivo ?? null],
  );
  return id;
}

function evento(id: string): EventRow {
  return {
    id: randomUUID(),
    organization_id: ORG,
    event_type: "lgpd.redact_received",
    entity_kind: "lgpd_request",
    entity_id: id,
    payload: { request_id: id, scope: "tenant" },
    metadata: {},
    consumed_by: [],
    attempts: 0,
  } as unknown as EventRow;
}

async function ler(id: string) {
  const { rows } = await pool.query(
    "select status, attempts, error_message, request_payload from lgpd_requests where id = $1",
    [id],
  );
  return rows[0] as {
    status: string;
    attempts: number;
    error_message: string | null;
    request_payload: Record<string, unknown>;
  };
}

async function anonimizado(id: string): Promise<boolean> {
  const { rows } = await pool.query("select is_anonymized from contacts where id = $1", [id]);
  return (rows[0] as { is_anonymized: boolean }).is_anonymized;
}

async function quebrar(id: string) {
  await pool.query(`
    create or replace function public.teste_quebra_contato() returns trigger language plpgsql as $$
    begin raise exception 'contato quebrado de proposito'; end $$`);
  await pool.query(
    `create trigger teste_quebra_contato before update on public.contacts for each row
     when (old.id = '${id}'::uuid) execute function public.teste_quebra_contato()`,
  );
}

async function consertar() {
  await pool.query("drop trigger if exists teste_quebra_contato on public.contacts");
}

function chamarAprovar(id: string) {
  return aprovar(
    new NextRequest(`http://localhost/api/v1/lgpd/requests/${id}/approve`, {
      method: "POST",
      headers: { "Idempotency-Key": randomUUID() },
      body: JSON.stringify({ approved_reason: "Conferido com a loja, pode seguir." }),
    }),
    { params: Promise.resolve({ id }) },
  );
}

beforeAll(async () => {
  await pool.query(
    `insert into organizations(id, slug, legal_name, display_name)
     select o, 'reprocessa-' || o, 'Loja', 'Loja' from unnest($1::uuid[]) o`,
    [ORGS],
  );
});

afterEach(async () => {
  await consertar();
  await pool.query("delete from contacts where organization_id = any($1) and not is_anonymized", [ORGS]);
  h.depoisDeLer = null;
  h.audit.length = 0;
  h.orgAtual = ORG;
  h.papel = "admin";
});

afterAll(async () => {
  await consertar();
  await pool.query("delete from event_log where organization_id = any($1)", [ORGS]);
  await pool.query("delete from idempotency_keys where organization_id = any($1)", [ORGS]);
  await pool.query("delete from lgpd_requests where organization_id = any($1)", [ORGS]);
  await pool.query("delete from storage_redaction_queue where organization_id = any($1)", [ORGS]);
  await pool.query("delete from contacts where organization_id = any($1)", [ORGS]);
  await pool.query("delete from organizations where id = any($1)", [ORGS]);
  await pool.end();
});

describe("exclusão em revisão: reprocessar", () => {
  it("o contato que falhou fica em revisão, a pessoa reprocessa e o pedido conclui", async () => {
    h.orgAtual = ORG;
    const bom = await contato();
    const ruim = await contato();
    const id = await pedidoDaLoja();
    await quebrar(ruim);
    expect((await processLgpdRedact(evento(id))).detail).toBe("partial_failure");
    expect(await ler(id)).toMatchObject({ status: "pending_review", error_message: "partial_failure" });
    expect(await anonimizado(bom)).toBe(true);
    expect(await anonimizado(ruim)).toBe(false);

    await consertar();
    expect((await chamarAprovar(id)).status).toBe(200);
    expect(await ler(id)).toMatchObject({ status: "processing", attempts: 0, error_message: null });
    expect((await ler(id)).request_payload).toMatchObject({ aprovacao_manual: true });

    expect((await processLgpdRedact(evento(id))).detail).toBe("tenant_completed");
    expect((await ler(id)).status).toBe("completed");
    expect(await anonimizado(ruim)).toBe(true);
  });

  it("só o contato da loja, e só o que existia quando o pedido chegou", async () => {
    const daLoja = await contato();
    const doWhatsapp = await contato({ source: "whatsapp" });
    const id = await pedidoDaLoja();
    const novo = await contato({ criadoEm: new Date(Date.now() + 60_000).toISOString() });

    expect((await processLgpdRedact(evento(id))).detail).toBe("tenant_completed");

    expect(await anonimizado(daLoja)).toBe(true);
    expect(await anonimizado(doWhatsapp)).toBe(false);
    expect(await anonimizado(novo)).toBe(false);
  });

  it("esgotadas as tentativas, a revisão continua sendo revisão", async () => {
    const id = await pedidoDaLoja({ status: "pending_review", attempts: 3, motivo: "partial_failure" });
    expect((await processLgpdRedact(evento(id))).detail).toBe("pending_review_aguarda_operador");
    expect(await ler(id)).toMatchObject({ status: "pending_review", attempts: 3, error_message: "partial_failure" });
  });

  it("pedido que mudou entre a leitura e a reivindicação não é reaberto", async () => {
    const titular = await contato();
    const id = await pedidoDaLoja();
    h.depoisDeLer = async () => {
      await pool.query("update lgpd_requests set status = 'refused', completed_at = now() where id = $1", [id]);
    };
    expect((await processLgpdRedact(evento(id))).detail).toBe("status_changed");
    expect((await ler(id)).status).toBe("refused");
    expect(await anonimizado(titular)).toBe(false);
  });

  it("pedido já concluído não é aprovado de novo", async () => {
    h.orgAtual = ORG;
    const id = await pedidoDaLoja({ status: "completed", attempts: 1 });
    expect((await chamarAprovar(id)).status).toBe(409);
    expect((await ler(id)).status).toBe("completed");
  });
});
