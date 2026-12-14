/**
 * A TELA "USO DE IA" SOMA TUDO, E SÓ DA PRÓPRIA ORGANIZAÇÃO (migration 0586).
 *
 * A rota buscava as linhas de `llm_calls` pelo PostgREST e somava em JS. O
 * PostgREST corta em `max_rows` (1000) e a consulta era ascendente: passada a
 * milésima chamada do período, os dias mais recentes sumiam — e os inbounds e
 * as passagens para uma pessoa cortavam do mesmo jeito. `fn_uso_de_ia` soma no
 * banco e devolve um jsonb só.
 *
 * O que este arquivo prova num Postgres real com o baseline aplicado:
 *
 *   1. Com MAIS de 1000 linhas em cada fonte, o total da função bate com a soma
 *      direta em SQL — inclusive o dia mais recente, o que o corte apagava.
 *   2. "Turnos do agente" são jobs distintos com chamada `agent_turn`, e o custo
 *      do turno inclui as outras chamadas do mesmo job.
 *   3. Isolamento: desde a migration 1250 `authenticated` não lê `llm_calls.cost_cents`
 *      (o dólar não chega à organização), e a rota chama a função pelo
 *      `service_role` com a organização da SESSÃO em `p_org`. Então `p_org` é a
 *      barreira: pedir A não soma nada de B, e pedir B devolve os dados de B
 *      (controle: o zero de A não é banco vazio). A pessoa de A que chama a função
 *      com a própria sessão é recusada pelo banco — não recebe número nenhum.
 *   4. `anon` não executa.
 */
import { randomUUID } from "node:crypto";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { sql } from "./psql-transporte";

const ORG_A = randomUUID();
const ORG_B = randomUUID();
const USUARIO_A = randomUUID();
const JOBS = [randomUUID(), randomUUID(), randomUUID()];
const DESDE = "2026-08-01T00:00:00.000Z";
const ATE = "2026-08-03T23:59:59.999Z";
const ASSINATURA = "public.fn_uso_de_ia(uuid, timestamptz, timestamptz, uuid, text)";

/** 1200 chamadas comuns + 7 do turno: 6 agent_turn em 3 jobs e 1 classify no job 1. */
const CHAMADAS_A = 1207;
const INBOUNDS_A = 1100;
const HANDOFFS_A = 1010;

interface Agregado {
  chamadas: number;
  custo_cents: number;
  input_tokens: number;
  cache_read_tokens: number;
  p50_latency_ms: number;
  p95_latency_ms: number;
  turnos: number;
  custo_dos_turnos_cents: number;
}
interface Uso {
  totais: Agregado;
  dias: Array<Agregado & { dia: string }>;
  purposes: Array<Agregado & { purpose: string }>;
  inbounds: Record<string, number>;
  handoffs: Record<string, number>;
}

function ultimaLinha(saida: string): string {
  return saida.split("\n").filter(Boolean).at(-1) ?? "";
}

function chamadaDoUso(papel: "authenticated" | "service_role" | "dono", org: string, purpose: string | null): string {
  const chamada = `select public.fn_uso_de_ia('${org}', '${DESDE}', '${ATE}', null, ${purpose ? `'${purpose}'` : "null"})::text;`;
  const prefixo =
    papel === "authenticated"
      ? `set role authenticated; select set_config('request.jwt.claims', '{"sub":"${USUARIO_A}","role":"authenticated"}', false);`
      : papel === "service_role"
        ? "set role service_role;"
        : "";
  return `${prefixo}\n${chamada}`;
}

/** `service_role` é o papel da rota (`/api/v1/ai/usage`, migration 1250). */
function usoComo(papel: "service_role" | "dono", org: string, purpose: string | null = null): Uso {
  return JSON.parse(ultimaLinha(sql(chamadaDoUso(papel, org, purpose)))) as Uso;
}

function recusadoComo(papel: "authenticated", org: string): string {
  try {
    sql(chamadaDoUso(papel, org, null));
    return "";
  } catch (err) {
    return String((err as Error).message);
  }
}

beforeAll(() => {
  sql(`
    insert into auth.users (id, email) values ('${USUARIO_A}', 'uso-ia-a-${USUARIO_A}@invariant.test');
    insert into organizations (id, slug, legal_name, display_name) values
      ('${ORG_A}', 'uso-ia-a-${ORG_A}', 'Uso A', 'Uso A'),
      ('${ORG_B}', 'uso-ia-b-${ORG_B}', 'Uso B', 'Uso B');
    insert into user_organizations (user_id, organization_id, role, accepted_at)
      values ('${USUARIO_A}', '${ORG_A}', 'manager', now());

    -- 1200 chamadas espalhadas nos 3 dias; o dia 3 é o "mais recente" que o corte apagava.
    insert into llm_calls (organization_id, purpose, provider, model, input_tokens, output_tokens,
                           cache_read_tokens, cost_cents, latency_ms, created_at)
    select '${ORG_A}', case when g % 4 = 0 then 'intent_router' else 'classify' end, 'anthropic', 'claude-x',
           100 + g % 50, 20, g % 60, (g % 7) * 0.5, 200 + (g * 37) % 5000,
           '${DESDE}'::timestamptz + make_interval(secs => (g - 1) * 215)
      from generate_series(1, 1200) g;

    insert into job_queue (id, organization_id, kind) values
      ('${JOBS[0]}', '${ORG_A}', 'watchdog'), ('${JOBS[1]}', '${ORG_A}', 'watchdog'), ('${JOBS[2]}', '${ORG_A}', 'watchdog');
    insert into llm_calls (organization_id, job_id, purpose, provider, model, cost_cents, latency_ms, created_at)
    select '${ORG_A}', j.id, 'agent_turn', 'anthropic', 'claude-x', 10, 1500, '2026-08-03T12:00:00Z'
      from (values ('${JOBS[0]}'::uuid), ('${JOBS[1]}'::uuid), ('${JOBS[2]}'::uuid)) j(id), generate_series(1, 2);
    insert into llm_calls (organization_id, job_id, purpose, provider, model, cost_cents, latency_ms, created_at)
      values ('${ORG_A}', '${JOBS[0]}', 'classify', 'anthropic', 'claude-x', 4, 300, '2026-08-03T12:00:01Z');

    -- B tem dados no MESMO período: o zero que A recebe tem de ser isolamento.
    insert into llm_calls (organization_id, purpose, provider, model, cost_cents, latency_ms, created_at)
    select '${ORG_B}', 'agent_turn', 'anthropic', 'claude-x', 999, 100, '2026-08-02T10:00:00Z'
      from generate_series(1, 5);
  `);

  const sessao = randomUUID();
  const contato = randomUUID();
  const conversa = randomUUID();
  sql(`
    insert into channel_sessions (id, organization_id, waha_session_name, webhook_secret_encrypted)
      values ('${sessao}', '${ORG_A}', 'uso-ia-${sessao}', '\\x00'::bytea);
    insert into contacts (id, organization_id, display_name) values ('${contato}', '${ORG_A}', 'Contato');
    insert into conversations (id, organization_id, contact_id, channel_session_id)
      values ('${conversa}', '${ORG_A}', '${contato}', '${sessao}');
    insert into messages (organization_id, conversation_id, channel_session_id, contact_id, type, direction, created_at)
    select '${ORG_A}', '${conversa}', '${sessao}', '${contato}', 'text', 'inbound',
           '${DESDE}'::timestamptz + make_interval(secs => g * 230)
      from generate_series(1, ${INBOUNDS_A}) g;
    insert into event_log (organization_id, event_type, entity_kind, created_at)
    select '${ORG_A}', 'ai.handoff_triggered', 'conversation', '${DESDE}'::timestamptz + make_interval(secs => g * 250)
      from generate_series(1, ${HANDOFFS_A}) g;
  `);
});

afterAll(() => {
  sql(`
    delete from organizations where id in ('${ORG_A}', '${ORG_B}');
    delete from auth.users where id = '${USUARIO_A}';
  `);
});

describe("fn_uso_de_ia soma tudo — mais de 1000 linhas por fonte", () => {
  it("o total bate com a soma direta em SQL, chamada a chamada", () => {
    const uso = usoComo("service_role", ORG_A);
    const [chamadas, custo, input, cacheRead, p50, p95] = ultimaLinha(
      sql(`select count(*), sum(cost_cents), sum(input_tokens), sum(cache_read_tokens),
                  percentile_disc(0.5) within group (order by latency_ms),
                  percentile_disc(0.95) within group (order by latency_ms)
             from llm_calls where organization_id = '${ORG_A}';`),
    ).split("|");

    expect(Number(chamadas)).toBe(CHAMADAS_A);
    expect(uso.totais.chamadas).toBe(CHAMADAS_A);
    expect(uso.totais.custo_cents).toBe(Number(custo));
    expect(uso.totais.input_tokens).toBe(Number(input));
    expect(uso.totais.cache_read_tokens).toBe(Number(cacheRead));
    expect(uso.totais.p50_latency_ms).toBe(Number(p50));
    expect(uso.totais.p95_latency_ms).toBe(Number(p95));
  });

  it("o dia mais recente está lá, e os dias somam o total", () => {
    const uso = usoComo("service_role", ORG_A);
    expect(uso.dias.map((d) => d.dia)).toEqual(["2026-08-01", "2026-08-02", "2026-08-03"]);
    expect(uso.dias.reduce((s, d) => s + d.chamadas, 0)).toBe(CHAMADAS_A);
    const recente = ultimaLinha(
      sql(`select count(*) from llm_calls where organization_id = '${ORG_A}' and created_at >= '2026-08-03T00:00:00Z';`),
    );
    expect(uso.dias.at(-1)?.chamadas).toBe(Number(recente));
  });

  it("inbounds e passagens para uma pessoa não cortam em 1000", () => {
    const uso = usoComo("service_role", ORG_A);
    expect(Object.values(uso.inbounds).reduce((s, n) => s + n, 0)).toBe(INBOUNDS_A);
    expect(Object.values(uso.handoffs).reduce((s, n) => s + n, 0)).toBe(HANDOFFS_A);
  });

  it("turno = job distinto com agent_turn, e o custo inclui as outras chamadas do job", () => {
    const uso = usoComo("service_role", ORG_A);
    expect(uso.totais.turnos).toBe(3);
    expect(uso.totais.custo_dos_turnos_cents).toBe(6 * 10 + 4);
    const porPurpose = Object.fromEntries(uso.purposes.map((p) => [p.purpose, p.chamadas]));
    expect(porPurpose.agent_turn).toBe(6);
  });

  it("o filtro por purpose continua valendo", () => {
    const uso = usoComo("service_role", ORG_A, "agent_turn");
    expect(uso.totais.chamadas).toBe(6);
    expect(uso.purposes.map((p) => p.purpose)).toEqual(["agent_turn"]);
  });
});

describe("fn_uso_de_ia não atravessa organização", () => {
  it("p_org é a barreira: pedir A não soma B, e pedir B devolve os dados de B", () => {
    const deA = usoComo("service_role", ORG_A);
    const deB = usoComo("service_role", ORG_B);
    expect(deB.totais.chamadas).toBe(5);
    expect(deA.totais.chamadas).toBe(CHAMADAS_A);
  });

  it("a pessoa de A, com a própria sessão, é recusada: o dólar não chega à organização (1250)", () => {
    for (const org of [ORG_A, ORG_B]) {
      expect(recusadoComo("authenticated", org)).toMatch(/permission denied/);
    }
  });

  it("anon não executa", () => {
    const anon = ultimaLinha(sql(`select has_function_privilege('anon', '${ASSINATURA}', 'execute');`));
    expect(anon).toBe("f");
  });
});

/**
 * O FOLLOW-UP CONTINUA CONTANDO COMO TURNO (migration 9097, #3897).
 *
 * O #3897 deu ao follow-up o ponto de IA `followup_turn`: a chamada principal do
 * job de follow-up passa a gravar `purpose = 'followup_turn'`, com ou sem modelo
 * escolhido no painel. Contando só `agent_turn`, o follow-up sumia calado do
 * cartão "Turnos do agente" e do custo médio por turno. Organização própria para
 * não mexer nos totais dos casos acima. O `kind` do job é `watchdog` como lá: a
 * função lê só `llm_calls.purpose`, e `followup_turn` em `job_queue` exigiria
 * contato (`job_queue_turn_needs_contact`) sem mudar nada do que se mede.
 */
describe("fn_uso_de_ia conta o follow-up como turno", () => {
  const ORG_C = randomUUID();
  const RESPOSTA = randomUUID();
  const FOLLOWUP = randomUUID();
  const FOLLOWUP_QUE_FALHOU = randomUUID();

  beforeAll(() => {
    sql(`
      insert into organizations (id, slug, legal_name, display_name)
        values ('${ORG_C}', 'uso-ia-c-${ORG_C}', 'Uso C', 'Uso C');
      insert into job_queue (id, organization_id, kind) values
        ('${RESPOSTA}', '${ORG_C}', 'watchdog'), ('${FOLLOWUP}', '${ORG_C}', 'watchdog'),
        ('${FOLLOWUP_QUE_FALHOU}', '${ORG_C}', 'watchdog');
      insert into llm_calls (organization_id, job_id, purpose, provider, model, cost_cents, latency_ms, status, created_at) values
        ('${ORG_C}', '${RESPOSTA}', 'agent_turn', 'anthropic', 'claude-x', 10, 1500, 'ok', '2026-08-02T12:00:00Z'),
        ('${ORG_C}', '${FOLLOWUP}', 'followup_turn', 'openrouter', 'modelo-barato', 12, 1500, 'ok', '2026-08-02T13:00:00Z'),
        ('${ORG_C}', '${FOLLOWUP}', 'classify', 'anthropic', 'claude-x', 3, 300, 'ok', '2026-08-02T13:00:01Z'),
        ('${ORG_C}', '${FOLLOWUP_QUE_FALHOU}', 'followup_turn', 'openrouter', 'modelo-barato', null, 900, 'erro', '2026-08-02T14:00:00Z');
    `);
  });

  afterAll(() => {
    sql(`delete from organizations where id = '${ORG_C}';`);
  });

  it("o job com followup_turn ok é turno, e o custo dele (o job inteiro) entra na média", () => {
    const uso = usoComo("dono", ORG_C);
    expect(uso.totais.turnos).toBe(2);
    expect(uso.totais.custo_dos_turnos_cents).toBe(10 + 12 + 3);
  });

  it("o custo por ponto continua separado: followup_turn tem linha própria", () => {
    const uso = usoComo("dono", ORG_C);
    const porPurpose = Object.fromEntries(uso.purposes.map((p) => [p.purpose, p.chamadas]));
    expect(porPurpose).toEqual({ agent_turn: 1, classify: 1, followup_turn: 2 });
  });
});
