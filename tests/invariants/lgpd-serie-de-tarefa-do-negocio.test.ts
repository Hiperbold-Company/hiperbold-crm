import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { Pool } from "pg";

import { criarPorta } from "@/lib/db";
import { criarProximaDaSerie, gerarOcorrencias } from "@/lib/tarefas/recorrencia";

/**
 * A SÉRIE DE TAREFA PRESA A UM NEGÓCIO DO TITULAR, NA ANONIMIZAÇÃO (migration 1074).
 *
 * A 0210 redige a tarefa com `contact_id` do titular, e a 1055 desliga a série
 * presa a um negócio dele. Faltava o TEXTO da série que só tem `lead_id`: o
 * título livre ("Ligar para Maria no 11 9…") ficava legível na série e em toda
 * ocorrência que ela gerou, porque a ocorrência copia o título.
 *
 * Este arquivo prova, pela função REAL da cascata (`fn_lgpd_cascade_redact_contact`,
 * não um `update is_anonymized` à mão: dentro dela o gatilho dispara antes de o
 * negócio ser redigido, e é esse o estado em que os vínculos precisam ser lidos):
 *
 *   1. série presa a um negócio do titular (`crm_leads.contact_id`) e as
 *      ocorrências dela ficam com título e descrição redigidos;
 *   2. a do negócio de OUTRA pessoa, a que o titular só está vinculado
 *      (`crm_lead_links`), continua ligada e gerando: dela saem só o nome completo,
 *      o e-mail e o telefone do titular (1294);
 *   3. a série do negócio do titular fica desligada e não gera mais nada, nem pela
 *      conclusão nem pelo agendador;
 *   4. a série de OUTRO contato, não anonimizado, não muda nada.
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

const ORG = "e1074000-0000-4000-8000-00000000000a";
const DONO = "e1074000-0000-4000-8000-000000000101";
const FUNIL = "e1074000-0000-4000-8000-000000000301";
const ETAPA = "e1074000-0000-4000-8000-000000000302";

const TITULAR = "e1074000-0000-4000-8000-000000000401";
const OUTRO = "e1074000-0000-4000-8000-000000000402";
const VIZINHO = "e1074000-0000-4000-8000-000000000403";

/** Negócio do titular pelo `contact_id`. */
const NEGOCIO_DIRETO = "e1074000-0000-4000-8000-000000000501";
/** Negócio de OUTRO, ligado ao titular só pelo `crm_lead_links`. */
const NEGOCIO_LIGADO = "e1074000-0000-4000-8000-000000000502";
/** Negócio do vizinho, que não é anonimizado. */
const NEGOCIO_VIZINHO = "e1074000-0000-4000-8000-000000000503";

/** Segunda-feira, 08:00 em Brasília. */
const SEGUNDA_8H = new Date("2026-11-16T11:00:00.000Z");
/** Segunda anterior, 9h em Brasília: prazo vencido, o agendador olharia a série. */
const SEGUNDA_PASSADA = new Date("2026-11-09T12:00:00.000Z");

const REGRA = JSON.stringify({ tipo: "semanal", dias: [1], dia_do_mes: null, hora: 9, ativa: true });

const TITULO = (nome: string) => `Ligar para ${nome} no 11 99999-0000`;
const DESCRICAO = "falar com a irmã dela, número do trabalho";

interface Linha {
  title: string;
  description: string | null;
  ativa: unknown;
}

async function linha(id: string): Promise<Linha> {
  const { rows } = await pool.query<Linha>(
    "select title, description, recurrence->'ativa' as ativa from crm_tasks where id = $1",
    [id],
  );
  if (!rows[0]) throw new Error(`tarefa ${id} sumiu`);
  return rows[0];
}

async function criarSerie(lead: string, nome: string): Promise<string> {
  const { rows } = await pool.query<{ id: string }>(
    `insert into crm_tasks
       (organization_id, title, description, due_date, priority, status, lead_id, assigned_to, recurrence)
     values ($1, $2, $3, $4, 'high', 'pending', $5, $6, $7::jsonb)
     returning id`,
    [ORG, TITULO(nome), DESCRICAO, SEGUNDA_PASSADA.toISOString(), lead, DONO, REGRA],
  );
  return rows[0]!.id;
}

async function criarOcorrencia(serie: string, lead: string, nome: string): Promise<string> {
  const { rows } = await pool.query<{ id: string }>(
    `insert into crm_tasks
       (organization_id, title, description, due_date, priority, status, lead_id, assigned_to, recurrence_source_id)
     values ($1, $2, $3, $4, 'high', 'done', $5, $6, $7)
     returning id`,
    [ORG, TITULO(nome), DESCRICAO, "2026-11-02T12:00:00.000Z", lead, DONO, serie],
  );
  return rows[0]!.id;
}

async function ocorrenciasDe(serie: string): Promise<number> {
  const { rows } = await pool.query<{ n: string }>(
    "select count(*)::text as n from crm_tasks where recurrence_source_id = $1",
    [serie],
  );
  return Number(rows[0]!.n);
}

let serieDireta = "";
let ocorrenciaDireta = "";
let serieLigada = "";
let ocorrenciaLigada = "";
let serieVizinha = "";
let ocorrenciaVizinha = "";

beforeAll(async () => {
  await pool.query(
    `insert into organizations (id, slug, legal_name, display_name, settings, timezone)
     values ($1, 'serie-lgpd-1074', 'Org 1074', 'Org 1074', '{}'::jsonb, 'America/Sao_Paulo')`,
    [ORG],
  );
  await pool.query(`insert into auth.users (id, email) values ($1, 'serie-lgpd-1074@invariant.test')`, [DONO]);
  await pool.query(
    `insert into user_organizations (user_id, organization_id, role, accepted_at, revoked_at)
     values ($1, $2, 'agent', now(), null)`,
    [DONO, ORG],
  );
  await pool.query(
    `insert into crm_pipelines (id, organization_id, name, slug) values ($1, $2, 'Funil', 'serie-lgpd-1074')`,
    [FUNIL, ORG],
  );
  await pool.query(
    `insert into crm_stages (id, organization_id, pipeline_id, name, slug, position)
     values ($1, $2, $3, 'Entrada', 'entrada-1074', 1000)`,
    [ETAPA, ORG, FUNIL],
  );
  await pool.query(
    `insert into contacts (id, organization_id, name, display_name, phone_number)
     values ($1, $4, 'Maria Silva', null, '+5511999990000'), ($2, $4, 'João Pereira', null, null), ($3, $4, 'Pedro Alves', null, null)`,
    [TITULAR, OUTRO, VIZINHO, ORG],
  );
  await pool.query(
    `insert into crm_leads (id, organization_id, pipeline_id, stage_id, contact_id, title, owner_user_id)
     values ($1, $4, $5, $6, $7, 'Renovação da Maria', $10),
            ($2, $4, $5, $6, $8, 'Contrato do João', $10),
            ($3, $4, $5, $6, $9, 'Proposta do Pedro', $10)`,
    [NEGOCIO_DIRETO, NEGOCIO_LIGADO, NEGOCIO_VIZINHO, ORG, FUNIL, ETAPA, TITULAR, OUTRO, VIZINHO, DONO],
  );
  await pool.query(
    `insert into crm_lead_links (organization_id, lead_id, target_kind, target_id, link_kind)
     values ($1, $2, 'contact', $3, 'participant')`,
    [ORG, NEGOCIO_LIGADO, TITULAR],
  );

  serieDireta = await criarSerie(NEGOCIO_DIRETO, "Maria");
  ocorrenciaDireta = await criarOcorrencia(serieDireta, NEGOCIO_DIRETO, "Maria");
  serieLigada = await criarSerie(NEGOCIO_LIGADO, "Maria Silva");
  ocorrenciaLigada = await criarOcorrencia(serieLigada, NEGOCIO_LIGADO, "Maria Silva");
  serieVizinha = await criarSerie(NEGOCIO_VIZINHO, "Pedro");
  ocorrenciaVizinha = await criarOcorrencia(serieVizinha, NEGOCIO_VIZINHO, "Pedro");
});

describe("anonimizar o titular alcança a série presa a um negócio dele (1074)", () => {
  it("CONTROLE: antes da anonimização o nome e o telefone estão legíveis na série e na ocorrência", async () => {
    for (const id of [serieDireta, ocorrenciaDireta, serieLigada, ocorrenciaLigada]) {
      const l = await linha(id);
      expect(l.title).toContain("Maria");
      expect(l.description).toContain("irmã");
    }
    expect((await linha(serieDireta)).ativa).toBe(true);
  });

  it("a cascata real redige série e ocorrência do negócio do titular", async () => {
    await pool.query("select public.fn_lgpd_cascade_redact_contact($1, $2, gen_random_uuid())", [ORG, TITULAR]);

    for (const id of [serieDireta, ocorrenciaDireta]) {
      const l = await linha(id);
      expect(l.title).toBe("Tarefa anonimizada");
      expect(l.description).toBeNull();
    }
  });

  it("no negócio de outra pessoa sai só o nome completo e o telefone dele", async () => {
    for (const id of [serieLigada, ocorrenciaLigada]) {
      const l = await linha(id);
      expect(l.title).toBe("Ligar para [contato anonimizado] no [contato anonimizado]");
      expect(l.description).toBe(DESCRICAO);
    }
  });

  it("a série do titular fica desligada e não gera mais nada; a do negócio de outra pessoa segue gerando", async () => {
    expect((await linha(serieDireta)).ativa).toBe(false);
    expect((await linha(serieLigada)).ativa).toBe(true);

    const desligada = await criarProximaDaSerie(
      db,
      { id: serieDireta, organization_id: ORG, recurrence_source_id: null, due_date: SEGUNDA_PASSADA },
      SEGUNDA_8H,
    );
    expect(desligada).toMatchObject({ criada: false, motivo: "desligada" });

    await criarProximaDaSerie(
      db,
      { id: serieLigada, organization_id: ORG, recurrence_source_id: null, due_date: SEGUNDA_PASSADA },
      SEGUNDA_8H,
    );
    await gerarOcorrencias(db, SEGUNDA_8H);
    expect(await ocorrenciasDe(serieDireta)).toBe(1);
    expect(await ocorrenciasDe(serieLigada)).toBe(2);
    const { rows } = await pool.query("select 1 from crm_tasks where recurrence_source_id = $1 and title like '%Maria%'", [serieLigada]);
    expect(rows).toHaveLength(0);
  });

  it("a série do vizinho, que não foi anonimizado, segue com o texto, ligada e gerando", async () => {
    for (const id of [serieVizinha, ocorrenciaVizinha]) {
      const l = await linha(id);
      expect(l.title).toBe(TITULO("Pedro"));
      expect(l.description).toBe(DESCRICAO);
    }
    expect((await linha(serieVizinha)).ativa).toBe(true);

    // O agendador da rodada acima (ou esta conclusão) gerou a próxima dela: a vizinha não parou.
    await criarProximaDaSerie(
      db,
      { id: serieVizinha, organization_id: ORG, recurrence_source_id: null, due_date: SEGUNDA_PASSADA },
      SEGUNDA_8H,
    );
    expect(await ocorrenciasDe(serieVizinha)).toBe(2);
  });
});
