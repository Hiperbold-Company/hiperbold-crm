/**
 * O TURNO ANTIGO NÃO CALA A IA DEPOIS DO «DEVOLVER AO AUTOMÁTICO».
 *
 * ─── O defeito, medido na issue ──────────────────────────────────────────────
 *
 * Um turno `inbound_turn` está `running`. A IA é pausada por token (só um UPDATE
 * de `bot_silenced_until`, sem evento de atribuição), e logo depois uma pessoa
 * clica «Devolver ao automático». O turno antigo termina chamando
 * `request_human_handoff`, que grava `contacts.force_human = true` e
 * `conversations.bot_silenced_until = 'infinity'` por cima da devolução: a IA
 * volta a ficar calada sem ninguém ter pedido.
 *
 * O `Assumir` já barrava o turno pelo gatilho `trg_interromper_turnos_ao_assumir`
 * (claim/transfer). A devolução não gera evento de atribuição e não mexe em
 * `service_revision` — então `requireCurrentAutonomousTurn`, a guarda que toda
 * escrita do turno atravessa, deixava passar.
 *
 * ─── A régua que este arquivo mede ──────────────────────────────────────────
 *
 * Toda devolução ao automático grava `conversations.metadata.ia_retomada.em`
 * (`fn_conversa_devolvida_ao_agente`, migration 1267). Se essa marca é POSTERIOR ao claim do
 * job, a conversa mudou de mão DURANTE o turno: o turno perde a vez e a guarda
 * recusa (`service_boundary_stale`), como já recusava depois de um `Assumir`.
 *
 * Controles, na mesma corrida:
 *   · devolução ANTERIOR ao claim não revoga — o turno nasceu já com a conversa
 *     de volta para a IA;
 *   · conversa nunca devolvida não revoga (comportamento anterior preservado);
 *   · `em` fora do formato ISO (jsonb é livre) não derruba a consulta.
 *
 * Roda no PostgreSQL descartável de `scripts/test-db.sh` (`pnpm test:db`), com o
 * `baseline.sql` inteiro: quem recusa é a guarda REAL, no SQL REAL.
 */
import pg from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

// O registro de auditoria abre a sessão do Next, que não existe aqui; não é o que se mede.
vi.mock("@/lib/audit", () => ({ audit: async () => undefined }));

import { guardServiceEffect, requireCurrentAutonomousTurn, withServiceJob } from "@/lib/atendimento/fronteira-server";
import type { JobRow } from "@/lib/agent-engine/queue/queue";
import { devolverAtendimentoAoAgente } from "@/lib/escalacao/retomada";
import { GOV_AGENT_A, seedGov } from "./gov-helpers";
import { sql } from "./psql-transporte";

const ORG = "59250001-0000-4000-8000-000000000001";
const CONTACT = "59250001-0000-4000-8000-000000000002";
const SESSION = "59250001-0000-4000-8000-000000000003";
const CONVERSATION = "59250001-0000-4000-8000-000000000004";

const pool = new pg.Pool({
  connectionString: `postgresql://postgres:postgres@127.0.0.1:${process.env.TEST_DB_PORT ?? 54329}/postgres`,
  max: 3,
});
afterAll(() => pool.end());

/** O job do turno, com o texto original da aquisição (µs preservados). */
async function turnoAtual(): Promise<JobRow> {
  return (
    await pool.query<JobRow>(
      "select *, locked_at::text as claim_acquired_at from job_queue where organization_id=$1 and status='running' order by created_at limit 1",
      [ORG],
    )
  ).rows[0]!;
}

/**
 * O turno já em `running`. O status da conversa é `pending` — o estado em que a
 * pausa por token a deixa — e o claim é o relógio de referência da devolução.
 */
function seedTurno() {
  sql(`insert into public.job_queue (organization_id, contact_id, kind, status, payload, locked_by, locked_at)
    values ('${ORG}', '${CONTACT}', 'inbound_turn', 'running',
      jsonb_build_object('service_boundary', jsonb_build_object(
        'organization_id', '${ORG}', 'contact_id', '${CONTACT}', 'conversation_id', '${CONVERSATION}',
        'service_revision', 1, 'demanda_id', null, 'demanda_revision', null)),
      'worker-turno-5925', now());`);
}

/**
 * A escrita que `devolverAtendimentoAoAgente` faz na conversa:
 * limpa o silêncio, devolve o comando à IA e grava a marca com o `em` pedido —
 * `depois` = 1 s após o claim; `antes` = 1 min antes dele.
 */
function devolverAoAutomatico(quando: "antes" | "depois") {
  const deslocamento = quando === "depois" ? "interval '1 second'" : "interval '-1 minute'";
  sql(`update public.conversations c
    set bot_silenced_until = null,
        last_handoff_at = null,
        last_handoff_reason = null,
        assignee_kind = 'ai',
        status = 'ai_handling',
        metadata = coalesce(c.metadata, '{}'::jsonb) || jsonb_build_object(
          'ia_retomada', jsonb_build_object(
            'em', to_char(((select j.locked_at from public.job_queue j
                             where j.organization_id = '${ORG}' and j.status = 'running'
                             order by j.created_at limit 1) + ${deslocamento}) at time zone 'UTC',
                          'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
            'por', 'pessoa'))
    where c.organization_id = '${ORG}' and c.id = '${CONVERSATION}';`);
}

function danoQueOTurnoAntigoFaria() {
  return {
    silencio: sql(`select coalesce(bot_silenced_until::text, 'nulo') from public.conversations
      where organization_id = '${ORG}' and id = '${CONVERSATION}';`),
    forceHuman: sql(`select force_human::text from public.contacts
      where organization_id = '${ORG}' and id = '${CONTACT}';`),
  };
}

/** As duas escritas da passagem, cada uma atrás da guarda REAL do turno. */
async function passagemDoTurnoAntigo() {
  await guardServiceEffect();
  await pool.query("update public.contacts set force_human = true where organization_id = $1 and id = $2", [
    ORG,
    CONTACT,
  ]);
  await pool.query(
    "update public.conversations set bot_silenced_until = 'infinity' where organization_id = $1 and id = $2",
    [ORG, CONVERSATION],
  );
}

beforeAll(() => {
  sql(`insert into public.organizations (id,slug,legal_name,display_name)
      values ('${ORG}','turno-5925','Turno','Turno') on conflict do nothing;
    insert into public.contacts (id,organization_id,display_name)
      values ('${CONTACT}','${ORG}','Cliente fictício') on conflict do nothing;
    insert into public.channel_sessions (id,organization_id,waha_session_name,webhook_secret_encrypted)
      values ('${SESSION}','${ORG}','turno-5925','\\x00'::bytea) on conflict do nothing;
    insert into public.conversations (id,organization_id,contact_id,channel_session_id,status)
      values ('${CONVERSATION}','${ORG}','${CONTACT}','${SESSION}','pending')
      on conflict do nothing;`);
});

beforeEach(() => {
  sql(`delete from public.job_queue where organization_id='${ORG}';
    update public.contacts set force_human=false where organization_id='${ORG}' and id='${CONTACT}';
    update public.conversations set status='pending', assigned_to_user_id=null, assignee_kind=null,
      bot_silenced_until=null, last_handoff_at=null, last_handoff_reason=null, metadata='{}'::jsonb
      where organization_id='${ORG}' and id='${CONVERSATION}';`);
});

describe("«Devolver ao automático» tira a vez do turno antigo", () => {
  it("devolução POSTERIOR ao claim: a passagem do turno antigo é recusada e a IA não é calada", async () => {
    seedTurno();
    const job = await turnoAtual();

    await withServiceJob(pool, job, async () => {
      // A pessoa devolve a conversa ao automático no meio do turno.
      devolverAoAutomatico("depois");

      await expect(passagemDoTurnoAntigo()).rejects.toThrow("service_boundary_stale");
    });

    // O que a passagem antiga teria gravado não está lá.
    expect(danoQueOTurnoAntigoFaria()).toEqual({ silencio: "nulo", forceHuman: "false" });
    // A marca da devolução é o que sobrou — a decisão de quem devolveu continua de pé.
    expect(
      sql(`select metadata->'ia_retomada'->>'por' from public.conversations
        where id = '${CONVERSATION}';`),
    ).toBe("pessoa");
  });

  it("devolução ANTERIOR ao claim: o turno nasceu depois dela e segue autorizado", async () => {
    seedTurno();
    devolverAoAutomatico("antes");
    const job = await turnoAtual();

    await expect(requireCurrentAutonomousTurn(pool, job)).resolves.toBeUndefined();
    await withServiceJob(pool, job, async () => {
      await expect(guardServiceEffect()).resolves.toBeUndefined();
    });
  });

  it("conversa nunca devolvida: a guarda não muda de comportamento", async () => {
    seedTurno();
    const job = await turnoAtual();

    await expect(requireCurrentAutonomousTurn(pool, job)).resolves.toBeUndefined();
  });

  it("marca com `em` fora do ISO: a leitura não derruba o turno por causa do jsonb livre", async () => {
    seedTurno();
    sql(`update public.conversations set metadata = jsonb_build_object(
      'ia_retomada', jsonb_build_object('em', 'ontem à tarde', 'por', 'pessoa'))
      where id = '${CONVERSATION}';`);
    const job = await turnoAtual();

    await expect(requireCurrentAutonomousTurn(pool, job)).resolves.toBeUndefined();
  });
});

/** Como o PostgREST atende a sessão de `usuario`: papel `authenticated`, com a RLS valendo. */
async function comoSessao(usuario: string, texto: string, params: unknown[]) {
  const c = await pool.connect();
  try {
    await c.query("begin");
    await c.query("set local role authenticated");
    await c.query("select set_config('request.jwt.claims',$1,true)", [
      JSON.stringify({ sub: usuario, role: "authenticated", aal: "aal1" }),
    ]);
    const r = await c.query(texto, params);
    await c.query("commit");
    return r;
  } catch (err) {
    await c.query("rollback");
    throw err;
  } finally {
    c.release();
  }
}

/** O client do PostgREST traduzido para SQL: só o transporte é dublê; funções, gatilhos e RLS são os do baseline. */
function clienteDoBanco(): Parameters<typeof devolverAtendimentoAoAgente>[0]["supabase"] {
  const consulta = (tabela: string) => {
    let dados: Record<string, unknown> | null = null;
    let modo: "select" | "update" | "insert" = "select";
    let colunas = "*";
    let resto = "";
    const filtros: string[] = [];
    const params: unknown[] = [];
    const p = (v: unknown) => `$${params.push(v)}`;
    const executar = async () => {
      try {
        const chaves = Object.keys(dados ?? {});
        const valores = chaves.map((c) => p(dados![c]));
        const onde = filtros.length ? ` where ${filtros.join(" and ")}` : "";
        const texto =
          modo === "select"
            ? `select ${colunas} from public.${tabela}${onde}${resto}`
            : modo === "update"
              ? `update public.${tabela} set ${chaves.map((c, i) => `${c}=${valores[i]}`).join(",")}${onde} returning ${colunas}`
              : `insert into public.${tabela} (${chaves.join(",")}) values (${valores.join(",")}) returning ${colunas}`;
        return { data: (await comoSessao(GOV_AGENT_A, texto, params)).rows as unknown[], error: null };
      } catch (err) {
        return { data: null, error: { message: (err as Error).message } };
      }
    };
    const q = {
      select: (c = "*") => ((colunas = c), q),
      update: (d: Record<string, unknown>) => ((modo = "update"), (dados = d), q),
      insert: (d: Record<string, unknown>) => ((modo = "insert"), (dados = d), q),
      eq: (c: string, v: unknown) => (filtros.push(`${c} = ${p(v)}`), q),
      neq: (c: string, v: unknown) => (filtros.push(`${c} <> ${p(v)}`), q),
      gt: (c: string, v: unknown) => (filtros.push(`${c} > ${p(v)}`), q),
      gte: (c: string, v: unknown) => (filtros.push(`${c} >= ${p(v)}`), q),
      is: (c: string) => (filtros.push(`${c} is null`), q),
      in: (c: string, v: unknown[]) => (filtros.push(`${c} = any(${p(v)})`), q),
      or: (texto: string) => {
        const m = /^(\w+)\.is\.null,\1\.lte\."(.+)"$/.exec(texto);
        if (!m) throw new Error(`dublê: or não traduzido ${texto}`);
        filtros.push(`(${m[1]} is null or ${m[1]} <= ${p(m[2])}::timestamptz)`);
        return q;
      },
      order: (c: string, o?: { ascending?: boolean }) => ((resto += ` order by ${c}${o?.ascending === false ? " desc" : ""}`), q),
      limit: (n: number) => ((resto += ` limit ${n}`), q),
      maybeSingle: async () => {
        const r = await executar();
        return r.error ? r : { data: r.data![0] ?? null, error: null };
      },
      then: (ok: (v: unknown) => unknown, falha?: (e: unknown) => unknown) => executar().then(ok, falha),
    };
    return q;
  };
  return {
    from: consulta,
    rpc: async (nome: string, args: Record<string, unknown>) => {
      const chaves = Object.keys(args);
      try {
        const { rows } = await comoSessao(
          GOV_AGENT_A,
          `select to_jsonb(public.${nome}(${chaves.map((c, i) => `${c} => $${i + 1}`).join(", ")})) as r`,
          chaves.map((c) => (args[c] !== null && typeof args[c] === "object" ? JSON.stringify(args[c]) : args[c])),
        );
        return { data: rows[0]?.r ?? null, error: null };
      } catch (err) {
        return { data: null, error: { message: (err as Error).message } };
      }
    },
  } as unknown as Parameters<typeof devolverAtendimentoAoAgente>[0]["supabase"];
}

describe("devolver uma conversa que JÁ está com a IA não derruba a resposta em andamento", () => {
  beforeAll(() => {
    seedGov();
    sql(`insert into public.user_organizations (organization_id,user_id,role,accepted_at)
      values ('${ORG}','${GOV_AGENT_A}','agent',now()) on conflict do nothing;`);
  });

  const devolver = () =>
    devolverAtendimentoAoAgente(
      {
        supabase: clienteDoBanco(),
        organizationId: ORG,
        actor: { type: "user", id: GOV_AGENT_A },
        requestId: "req-devolver",
      } as Parameters<typeof devolverAtendimentoAoAgente>[0],
      { conversationId: CONVERSATION, expectedAssignee: null },
    );

  it("sem trava nenhuma: o turno que está respondendo continua autorizado", async () => {
    sql(`update public.conversations set status='ai_handling', assignee_kind='ai' where id='${CONVERSATION}';`);
    seedTurno();
    const job = await turnoAtual();

    expect(await devolver()).toMatchObject({ ok: true });

    await expect(requireCurrentAutonomousTurn(pool, job)).resolves.toBeUndefined();
    expect(sql(`select status || '/' || assignee_kind from public.conversations where id='${CONVERSATION}';`)).toBe(
      "ai_handling/ai",
    );
  });

  it.each([
    ["conversa em silêncio", `update public.conversations set bot_silenced_until='infinity' where id='${CONVERSATION}';`],
    ["contato só com humano", `update public.contacts set force_human=true where id='${CONTACT}';`],
  ])("controle, %s: a devolução é de verdade e o turno antigo perde a vez", async (_nome, trava) => {
    seedTurno();
    const job = await turnoAtual();
    sql(trava);

    expect(await devolver()).toMatchObject({ ok: true });

    await expect(requireCurrentAutonomousTurn(pool, job)).rejects.toThrow("service_boundary_stale");
    expect(danoQueOTurnoAntigoFaria()).toEqual({ silencio: "nulo", forceHuman: "false" });
  });
});
