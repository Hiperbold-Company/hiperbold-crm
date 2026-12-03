import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { Pool } from "pg";

import { criarPorta } from "@/lib/db";
import { aplicarPlanoDeTarefas, contarNegociosRodando } from "@/lib/tarefas/plano";

/**
 * Planos de tarefa: as colunas Funil, Rodando em e Status, contra Postgres de verdade.
 *
 * O que este arquivo prova (e por que não é unitário: a regra de "rodando em" é SQL
 * sobre jsonb — `payload->'tarefa_ids'` — e banco falso não a prova):
 *
 *   1. plano SEM os campos novos (gravado antes) aplica normalmente — lê como ligado e
 *      de todos os funis;
 *   2. plano desligado é recusado (`plano_desligado`) e não escreve nada;
 *   3. plano de um funil só aplica em negócio daquele funil (`outro_funil`);
 *   4. "Rodando em" conta negócios ABERTOS com tarefa do plano ainda PENDENTE, uma vez
 *      por negócio: negócio ganho, ou com todas as tarefas feitas, sai da conta; e a
 *      organização B nunca entra na conta da A.
 */
vi.mock("@/lib/audit", () => ({ audit: vi.fn(async () => undefined) }));
vi.mock("@/lib/notifications/web_push", () => ({
  enviarPushAoUsuario: vi.fn(async () => undefined),
}));

if (!process.env.TEST_DB_PORT) throw new Error("TEST_DB_PORT ausente — execute pnpm test:db");

const pool = new Pool({
  connectionString: `postgresql://postgres:postgres@127.0.0.1:${process.env.TEST_DB_PORT}/postgres`,
  max: 4,
});
const db = criarPorta(pool);

afterAll(async () => {
  await pool.end();
});

const ORG_A = "e3716000-0000-4000-8000-00000000000a";
const ORG_B = "e3716000-0000-4000-8000-00000000000b";
const DONO_A = "e3716000-0000-4000-8000-000000000101";
const DONO_B = "e3716000-0000-4000-8000-000000000201";
const FUNIL_1 = "e3716000-0000-4000-8000-000000000301";
const ETAPA_1 = "e3716000-0000-4000-8000-000000000302";
const FUNIL_2 = "e3716000-0000-4000-8000-000000000311";
const ETAPA_2 = "e3716000-0000-4000-8000-000000000312";
const FUNIL_B = "e3716000-0000-4000-8000-000000000321";
const ETAPA_B = "e3716000-0000-4000-8000-000000000322";
const CONTATO_A = "e3716000-0000-4000-8000-000000000401";
const CONTATO_B = "e3716000-0000-4000-8000-000000000402";

const LEAD_ABERTO_1 = "e3716000-0000-4000-8000-000000000501";
const LEAD_ABERTO_2 = "e3716000-0000-4000-8000-000000000502";
const LEAD_TAREFAS_FEITAS = "e3716000-0000-4000-8000-000000000503";
const LEAD_GANHO = "e3716000-0000-4000-8000-000000000504";
const LEAD_FUNIL_2 = "e3716000-0000-4000-8000-000000000505";
const LEAD_B = "e3716000-0000-4000-8000-000000000506";

const AGORA = new Date("2026-12-01T12:00:00.000Z");

const PASSOS = [
  { ordem: 1, titulo: "Ligar", vence_em_dias: 1, atribuir_a: "dono_do_lead" },
  { ordem: 2, titulo: "Cobrar", vence_em_dias: 3, atribuir_a: "dono_do_lead" },
];

/** Plano ANTIGO: nenhum dos campos novos. */
const PLANO_ANTIGO = { id: "plano-antigo", nome: "Antigo", passos: PASSOS };
const PLANO_DO_FUNIL_1 = {
  id: "plano-funil-1",
  nome: "Só do funil 1",
  pipeline_id: FUNIL_1,
  passos: PASSOS,
};
const PLANO_DESLIGADO = { id: "plano-desligado", nome: "Desligado", ativo: false, passos: PASSOS };

const SETTINGS = { task_plans: [PLANO_ANTIGO, PLANO_DO_FUNIL_1, PLANO_DESLIGADO] };

function pedido(leadId: string, planoId: string, organizationId = ORG_A) {
  return { organizationId, leadId, planoId, origem: "teste:planos-colunas", agora: AGORA };
}

async function contagem(organizationId = ORG_A) {
  return contarNegociosRodando(db, organizationId);
}

beforeAll(async () => {
  await pool.query(
    `insert into organizations (id, slug, legal_name, display_name, settings)
     values ($1, 'planos-colunas-a', 'Org A', 'Org A', $3),
            ($2, 'planos-colunas-b', 'Org B', 'Org B', $3)`,
    [ORG_A, ORG_B, SETTINGS],
  );
  await pool.query(
    `insert into auth.users (id, email) values
       ($1, 'planos-colunas-a@invariant.test'),
       ($2, 'planos-colunas-b@invariant.test')`,
    [DONO_A, DONO_B],
  );
  await pool.query(
    `insert into user_organizations (user_id, organization_id, role, accepted_at, revoked_at) values
       ($1, $2, 'manager', now(), null),
       ($3, $4, 'manager', now(), null)`,
    [DONO_A, ORG_A, DONO_B, ORG_B],
  );
  await pool.query(
    `insert into crm_pipelines (id, organization_id, name, slug) values
       ($1, $2, 'Funil 1', 'planos-colunas-1'),
       ($3, $2, 'Funil 2', 'planos-colunas-2'),
       ($4, $5, 'Funil B', 'planos-colunas-b')`,
    [FUNIL_1, ORG_A, FUNIL_2, FUNIL_B, ORG_B],
  );
  await pool.query(
    `insert into crm_stages (id, organization_id, pipeline_id, name, slug, position) values
       ($1, $2, $3, 'Entrada', 'entrada-1', 1000),
       ($4, $2, $5, 'Entrada', 'entrada-2', 1000),
       ($6, $7, $8, 'Entrada', 'entrada-b', 1000)`,
    [ETAPA_1, ORG_A, FUNIL_1, ETAPA_2, FUNIL_2, ETAPA_B, ORG_B, FUNIL_B],
  );
  await pool.query(
    `insert into contacts (id, organization_id, name) values
       ($1, $2, 'Ana'), ($3, $4, 'Bia')`,
    [CONTATO_A, ORG_A, CONTATO_B, ORG_B],
  );
  await pool.query(
    `insert into crm_leads (id, organization_id, pipeline_id, stage_id, contact_id, title, owner_user_id) values
       ($1, $2, $3, $4, $5, 'Aberto 1', $6),
       ($7, $2, $3, $4, $5, 'Aberto 2', $6),
       ($8, $2, $3, $4, $5, 'Tarefas feitas', $6),
       ($9, $2, $3, $4, $5, 'Ganho', $6),
       ($10, $2, $11, $12, $5, 'No funil 2', $6),
       ($13, $14, $15, $16, $17, 'Da B', $18)`,
    [
      LEAD_ABERTO_1, ORG_A, FUNIL_1, ETAPA_1, CONTATO_A, DONO_A,
      LEAD_ABERTO_2, LEAD_TAREFAS_FEITAS, LEAD_GANHO,
      LEAD_FUNIL_2, FUNIL_2, ETAPA_2,
      LEAD_B, ORG_B, FUNIL_B, ETAPA_B, CONTATO_B, DONO_B,
    ],
  );
});

describe("aplicar plano: ligado e funil", () => {
  it("⭐ plano antigo, sem os campos novos, aplica (lê como ligado e de todos os funis)", async () => {
    const r = await aplicarPlanoDeTarefas(db, pedido(LEAD_FUNIL_2, PLANO_ANTIGO.id));
    expect(r.ok).toBe(true);
  });

  it("⭐ plano desligado é recusado e não escreve tarefa", async () => {
    const antes = await pool.query(
      `select count(*)::int as n from crm_tasks where organization_id = $1`,
      [ORG_A],
    );
    const r = await aplicarPlanoDeTarefas(db, pedido(LEAD_ABERTO_1, PLANO_DESLIGADO.id));
    expect(r).toEqual({ ok: false, codigo: "plano_desligado" });
    const depois = await pool.query(
      `select count(*)::int as n from crm_tasks where organization_id = $1`,
      [ORG_A],
    );
    expect(depois.rows[0].n).toBe(antes.rows[0].n);
  });

  it("⭐ plano de um funil recusa negócio de outro funil e aceita o do funil dele", async () => {
    const fora = await aplicarPlanoDeTarefas(db, pedido(LEAD_FUNIL_2, PLANO_DO_FUNIL_1.id));
    expect(fora).toEqual({ ok: false, codigo: "outro_funil" });
    const dentro = await aplicarPlanoDeTarefas(db, pedido(LEAD_ABERTO_1, PLANO_DO_FUNIL_1.id));
    expect(dentro.ok).toBe(true);
  });
});

describe("Rodando em", () => {
  it("⭐ conta negócio aberto com tarefa do plano pendente; sai o ganho e o de tarefas feitas", async () => {
    for (const lead of [LEAD_ABERTO_2, LEAD_TAREFAS_FEITAS, LEAD_GANHO]) {
      const r = await aplicarPlanoDeTarefas(db, pedido(lead, PLANO_ANTIGO.id));
      expect(r.ok).toBe(true);
    }
    // Todas as tarefas do negócio "Tarefas feitas" concluídas.
    await pool.query(
      `update crm_tasks set status = 'done' where organization_id = $1 and lead_id = $2`,
      [ORG_A, LEAD_TAREFAS_FEITAS],
    );
    // Uma tarefa em andamento (e a outra feita) ainda é "rodando".
    await pool.query(
      `update crm_tasks set status = 'in_progress'
        where id = (select id from crm_tasks where organization_id = $1 and lead_id = $2 limit 1)`,
      [ORG_A, LEAD_ABERTO_2],
    );
    // Negócio ganho com tarefa pendente não conta.
    await pool.query(`update crm_leads set status = 'won', closed_at = now() where id = $1`, [
      LEAD_GANHO,
    ]);

    const mapa = await contagem();
    // plano antigo: LEAD_FUNIL_2 (pendente) + LEAD_ABERTO_2 (em andamento). Fora: feitas, ganho.
    expect(mapa[PLANO_ANTIGO.id]).toBe(2);
    expect(mapa[PLANO_DO_FUNIL_1.id]).toBe(1);
    expect(mapa[PLANO_DESLIGADO.id]).toBeUndefined();
  });

  it("⭐ um negócio conta uma vez por plano, mesmo com várias tarefas pendentes", async () => {
    const { rows } = await pool.query(
      `select count(*)::int as n from crm_tasks
        where organization_id = $1 and lead_id = $2 and status in ('pending','in_progress')`,
      [ORG_A, LEAD_ABERTO_1],
    );
    expect(rows[0].n).toBeGreaterThan(1);
    expect((await contagem())[PLANO_DO_FUNIL_1.id]).toBe(1);
  });

  it("⭐ a organização B não entra na conta da A (e vice-versa)", async () => {
    const r = await aplicarPlanoDeTarefas(db, pedido(LEAD_B, PLANO_ANTIGO.id, ORG_B));
    expect(r.ok).toBe(true);
    expect((await contagem(ORG_B))[PLANO_ANTIGO.id]).toBe(1);
    expect((await contagem())[PLANO_ANTIGO.id]).toBe(2);
  });

  it("marca sem `tarefa_ids` (formato antigo) não derruba a consulta nem conta", async () => {
    await pool.query(
      `insert into crm_lead_activities
         (organization_id, lead_id, type, source_module, actor_kind, reason, payload)
       values ($1, $2, 'task_plan_applied', 'tarefas', 'system', 'marca antiga',
               '{"plano_id":"plano-sem-ids"}'::jsonb)`,
      [ORG_A, LEAD_ABERTO_1],
    );
    const mapa = await contagem();
    expect(mapa["plano-sem-ids"]).toBeUndefined();
    expect(mapa[PLANO_ANTIGO.id]).toBe(2);
  });
});
