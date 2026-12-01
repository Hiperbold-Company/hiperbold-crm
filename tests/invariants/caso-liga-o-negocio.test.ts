import { afterAll, beforeAll, describe, expect, it } from "vitest";
import pg from "pg";

import { openCase } from "@/lib/agent-engine/agent/human-cases";

/**
 * B12 — `openCase` grava em `agent_cases.lead_id` o negócio ABERTO mais recente do
 * contato da conversa, da mesma organização. Postgres real (`pnpm test:db`): é o
 * banco que decide qual linha o SELECT escolhe, e um dublê não provaria isso.
 */
const container = process.env.TEST_DB_CONTAINER;
if (!container) {
  throw new Error("TEST_DB_CONTAINER not set — rode via `pnpm test:db` (scripts/test-db.sh)");
}

const PORT = Number(process.env.TEST_DB_PORT ?? 54329);
const pool = new pg.Pool({
  connectionString: `postgresql://postgres:postgres@127.0.0.1:${PORT}/postgres`,
  max: 2,
});

const ORG_A = "dddddddd-0000-4000-8000-000000000001";
const ORG_B = "dddddddd-0000-4000-8000-000000000011";
const PIPE_A = "dddddddd-0000-4000-8000-000000000021";
const PIPE_B = "dddddddd-0000-4000-8000-000000000022";
const STAGE_A = "dddddddd-0000-4000-8000-000000000031";
const STAGE_B = "dddddddd-0000-4000-8000-000000000032";

const entrada = { title: "Pedido fora da política", summary: "Resumo.", blocker: "Precisa de uma pessoa." };

async function seedOrg(org: string, pipe: string, stage: string) {
  const sufixo = org.slice(-4);
  await pool.query(
    `insert into organizations (id, slug, legal_name, display_name)
     values ($1, $2, 'Org de Prova', 'Org de Prova') on conflict (id) do nothing`,
    [org, `b12-${sufixo}`],
  );
  await pool.query(
    `insert into crm_pipelines (id, organization_id, name, slug) values ($1, $2, 'Funil', $3) on conflict (id) do nothing`,
    [pipe, org, `funil-${sufixo}`],
  );
  await pool.query(
    `insert into crm_stages (id, organization_id, pipeline_id, name, slug, position)
     values ($1, $2, $3, 'Novo', 'novo', 1000) on conflict (id) do nothing`,
    [stage, org, pipe],
  );
}

/** Um contato + uma conversa na org. Devolve os ids (um sufixo por cenário). */
async function seedConversa(org: string, n: string) {
  const contato = `dddddddd-0000-4000-8000-0000000001${n}`;
  const sessao = `dddddddd-0000-4000-8000-0000000002${n}`;
  const conversa = `dddddddd-0000-4000-8000-0000000003${n}`;
  await pool.query(
    `insert into contacts (id, organization_id, name, phone_number) values ($1, $2, 'Contato', $3) on conflict (id) do nothing`,
    [contato, org, `+5511700000${n}`],
  );
  await pool.query(
    `insert into channel_sessions (id, organization_id, waha_session_name, status, webhook_secret_encrypted)
     values ($1, $2, $3, 'WORKING', '\\x00'::bytea) on conflict (id) do nothing`,
    [sessao, org, `b12-sessao-${n}`],
  );
  await pool.query(
    `insert into conversations (id, organization_id, contact_id, channel_session_id, status, is_group)
     values ($1, $2, $3, $4, 'ai_handling', false) on conflict (id) do nothing`,
    [conversa, org, contato, sessao],
  );
  return { contato, conversa };
}

async function seedNegocio(org: string, pipe: string, stage: string, contato: string, titulo: string, status: "open" | "won", criadoEm: string) {
  const { rows } = await pool.query<{ id: string }>(
    `insert into crm_leads (organization_id, pipeline_id, stage_id, contact_id, title, status, closed_at, created_at)
     values ($1, $2, $3, $4, $5, $6, case when $6 = 'won' then now() end, $7) returning id`,
    [org, pipe, stage, contato, titulo, status, criadoEm],
  );
  return rows[0]!.id;
}

async function leadDoCaso(caseId: string) {
  const { rows } = await pool.query<{ lead_id: string | null }>(`select lead_id from agent_cases where id = $1`, [caseId]);
  return rows[0]!.lead_id;
}

beforeAll(async () => {
  await seedOrg(ORG_A, PIPE_A, STAGE_A);
  await seedOrg(ORG_B, PIPE_B, STAGE_B);
});

afterAll(async () => {
  await pool.end();
});

describe("B12 — o caso nasce ligado ao negócio aberto do contato", () => {
  it("grava o negócio ABERTO mais recente (ignora ganho e o mais antigo)", async () => {
    const { contato, conversa } = await seedConversa(ORG_A, "01");
    await seedNegocio(ORG_A, PIPE_A, STAGE_A, contato, "antigo", "open", "2026-11-01T10:00:00Z");
    const recente = await seedNegocio(ORG_A, PIPE_A, STAGE_A, contato, "recente", "open", "2026-11-20T10:00:00Z");
    await seedNegocio(ORG_A, PIPE_A, STAGE_A, contato, "ganho-mais-novo", "won", "2026-11-25T10:00:00Z");

    const r = await openCase(pool, { tenantId: ORG_A, conversationId: conversa }, entrada);
    if (!r.ok) throw new Error("caso não abriu");
    expect(await leadDoCaso(r.caseId)).toBe(recente);
  });

  it("sem negócio aberto, lead_id fica NULL", async () => {
    const { contato, conversa } = await seedConversa(ORG_A, "02");
    await seedNegocio(ORG_A, PIPE_A, STAGE_A, contato, "ganho", "won", "2026-11-25T10:00:00Z");
    const r = await openCase(pool, { tenantId: ORG_A, conversationId: conversa }, entrada);
    if (!r.ok) throw new Error("caso não abriu");
    expect(await leadDoCaso(r.caseId)).toBeNull();
  });

  it("negócio de outra organização nunca é escolhido", async () => {
    const { contato, conversa } = await seedConversa(ORG_A, "03");
    // Mesmo contact_id, mas o negócio é da ORG_B: não pode ser o escolhido.
    // O gatilho `fn_lead_so_liga_a_propria_empresa` já recusa essa linha num INSERT de
    // hoje ("Contato não encontrado."). Ela ainda pode existir em banco que a gravou antes
    // do gatilho; então a prova a grava com os gatilhos desligados NESTA conexão, para
    // medir o filtro de organização do próprio `openCase`, e não só a guarda do banco.
    const cli = await pool.connect();
    try {
      await cli.query("set session_replication_role = replica");
      await cli.query(
        `insert into crm_leads (organization_id, pipeline_id, stage_id, contact_id, title, status, created_at)
         values ($1, $2, $3, $4, 'de-outra-org', 'open', '2026-11-25T10:00:00Z')`,
        [ORG_B, PIPE_B, STAGE_B, contato],
      );
    } finally {
      await cli.query("reset session_replication_role");
      cli.release();
    }
    try {
      const r = await openCase(pool, { tenantId: ORG_A, conversationId: conversa }, entrada);
      if (!r.ok) throw new Error("caso não abriu");
      expect(await leadDoCaso(r.caseId)).toBeNull();
    } finally {
      // A linha cruzada não fica no banco compartilhado do `test:db` para outras varreduras.
      await pool.query(`delete from crm_leads where organization_id = $1 and contact_id = $2`, [ORG_B, contato]);
    }
  });
});
