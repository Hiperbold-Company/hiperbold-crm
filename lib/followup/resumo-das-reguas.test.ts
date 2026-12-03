/**
 * O que o cartão da régua afirma tem de sair do banco da PRÓPRIA organização e
 * só do que existe: o gatilho em frase para todo `kind` do schema, a contagem
 * de tentativas pelo grafo da versão ativa, o agente pelo vínculo publicado e as
 * três contagens pelo `outcome` gravado.
 *
 * O banco aqui é um dublê em memória que APLICA os filtros (`eq`, `in`, `is`):
 * linhas de outra organização estão no meio, e o teste só passa se a consulta as
 * deixar de fora. Um dublê que ignorasse filtro aprovaria o vazamento.
 */
import { describe, expect, it } from "vitest";

import { triggerConfigSchema } from "./api-schemas";
import {
  carregarResumoDasReguas,
  contarFilaPendente,
  duracaoLegivel,
  fraseDoGatilho,
  tentativasDoGrafo,
} from "./resumo-das-reguas";

const t = (texto: string) => texto;
const ORG = "00000000-0000-4000-8000-0000000000a1";
const OUTRA = "00000000-0000-4000-8000-0000000000b2";
const P1 = "10000000-0000-4000-8000-000000000001";
const P2 = "10000000-0000-4000-8000-000000000002";
const V1 = "20000000-0000-4000-8000-000000000001";
const ETAPA = "30000000-0000-4000-8000-000000000001";
const AG = "40000000-0000-4000-8000-000000000001";

type Linha = Record<string, unknown>;
type Tabelas = Record<string, Linha[]>;

/** Dublê mínimo do query builder do Supabase, com filtros de verdade. */
function bancoEmMemoria(tabelas: Tabelas) {
  const consultasSemOrg: string[] = [];
  const from = (tabela: string) => {
    const filtros: Array<(l: Linha) => boolean> = [];
    let soContagem = false;
    let temOrg = false;
    const b = {
      select(_cols: string, opts?: { head?: boolean }) {
        soContagem = opts?.head === true;
        return b;
      },
      eq(col: string, val: unknown) {
        if (col === "organization_id") temOrg = true;
        filtros.push((l) => l[col] === val);
        return b;
      },
      in(col: string, vals: unknown[]) {
        filtros.push((l) => vals.includes(l[col]));
        return b;
      },
      is(col: string, val: unknown) {
        filtros.push((l) => (l[col] ?? null) === val);
        return b;
      },
      then(resolve: (v: unknown) => unknown) {
        if (!temOrg) consultasSemOrg.push(tabela);
        const rows = (tabelas[tabela] ?? []).filter((l) => filtros.every((f) => f(l)));
        resolve(soContagem ? { count: rows.length, data: null, error: null } : { data: rows, error: null });
      },
    };
    return b;
  };
  return { client: { from } as never, consultasSemOrg };
}

function enrollment(org: string, pointer: string, extra: Linha = {}): Linha {
  return { organization_id: org, pointer_id: pointer, lane: "followup", status: "completed", outcome: null, ...extra };
}

describe("fraseDoGatilho", () => {
  it("fala de todo tipo de gatilho que o schema aceita", () => {
    const configs = [
      { kind: "manual" },
      { kind: "webhook" },
      { kind: "lead_created" },
      { kind: "appointment_no_show" },
      { kind: "case_opened" },
      { kind: "conversation_end", params: {} },
      { kind: "stage_change", params: { stage_id: ETAPA } },
      { kind: "silence", params: { threshold_minutes: 120 } },
      { kind: "inbound_after_silence", params: { threshold_minutes: 1440 } },
    ];
    for (const c of configs) {
      expect(triggerConfigSchema.safeParse(c).success, c.kind).toBe(true);
      const frase = fraseDoGatilho(c, t, "Proposta");
      expect(frase, c.kind).toBeTruthy();
      expect(frase).not.toContain(c.kind);
    }
  });

  it("silêncio e retorno trazem a duração por extenso", () => {
    expect(fraseDoGatilho({ kind: "silence", params: { threshold_minutes: 30 } }, t)).toBe(
      "Quando o cliente fica sem responder por 30 min",
    );
    expect(fraseDoGatilho({ kind: "silence", params: { threshold_minutes: 120 } }, t)).toBe(
      "Quando o cliente fica sem responder por 2 h",
    );
    expect(fraseDoGatilho({ kind: "inbound_after_silence", params: { threshold_minutes: 4320 } }, t)).toBe(
      "Quando o cliente volta depois de 3 dias sem falar",
    );
  });

  it("etapa leva o nome quando se sabe e degrada sem ele", () => {
    const c = { kind: "stage_change", params: { stage_id: ETAPA } };
    expect(fraseDoGatilho(c, t, "Proposta")).toBe("Quando um negócio entra na etapa «Proposta»");
    expect(fraseDoGatilho(c, t, null)).toBe("Quando um negócio muda de etapa");
  });

  it("não inventa: kind desconhecido, lixo ou silêncio sem prazo viram null", () => {
    expect(fraseDoGatilho({ kind: "marte" }, t)).toBeNull();
    expect(fraseDoGatilho(null, t)).toBeNull();
    expect(fraseDoGatilho("silence", t)).toBeNull();
    expect(fraseDoGatilho({ kind: "silence" }, t)).toBeNull();
  });
});

describe("duracaoLegivel", () => {
  it("combina unidades e concorda singular e plural", () => {
    expect(duracaoLegivel(90, t)).toBe("1 h 30 min");
    expect(duracaoLegivel(1440, t)).toBe("1 dia");
    expect(duracaoLegivel(1500, t)).toBe("1 dia 1 h");
  });
});

describe("tentativasDoGrafo", () => {
  it("conta só os nós que mandam mensagem", () => {
    const graph = {
      nodes: [{ type: "trigger" }, { type: "action" }, { type: "wait" }, { type: "action" }, { type: "end" }],
    };
    expect(tentativasDoGrafo(graph)).toBe(2);
  });
  it("grafo ilegível não vira zero inventado", () => {
    expect(tentativasDoGrafo(null)).toBeNull();
    expect(tentativasDoGrafo({})).toBeNull();
  });
});

describe("carregarResumoDasReguas", () => {
  const tabelas = (): Tabelas => ({
    crm_stages: [
      { id: ETAPA, organization_id: ORG, name: "Proposta" },
      { id: ETAPA, organization_id: OUTRA, name: "Etapa da outra empresa" },
    ],
    followup_flow_versions: [
      { id: V1, organization_id: ORG, graph: { nodes: [{ type: "action" }, { type: "action" }, { type: "action" }] } },
    ],
    ai_agent_versions: [
      { organization_id: ORG, status: "published", agent_id: AG, followup: { enabled: true, flow_pointer_ids: [P1] } },
      // vínculo da outra empresa com o MESMO ponteiro: não pode aparecer.
      { organization_id: OUTRA, status: "published", agent_id: "outro", followup: { enabled: true, flow_pointer_ids: [P1] } },
    ],
    ai_agents: [
      { id: AG, organization_id: ORG, name: "Clara" },
      { id: "outro", organization_id: OUTRA, name: "Agente alheio" },
    ],
    followup_enrollments: [
      enrollment(ORG, P1, { outcome: "replied" }),
      enrollment(ORG, P1, { outcome: "replied" }),
      enrollment(ORG, P1, { outcome: "opted_out" }),
      enrollment(ORG, P1, { outcome: "exhausted" }),
      enrollment(ORG, P1, { status: "active" }),
      // Automação não é follow-up; outra empresa não é nossa.
      enrollment(ORG, P1, { lane: "automacao", outcome: "replied" }),
      enrollment(OUTRA, P1, { outcome: "replied" }),
      enrollment(OUTRA, P1, { outcome: "opted_out" }),
    ],
  });

  const ponteiros = [
    { id: P1, active_version_id: V1, trigger_config: { kind: "stage_change", params: { stage_id: ETAPA } } },
    { id: P2, active_version_id: null, trigger_config: { kind: "manual" } },
  ];

  it("monta o resumo de cada régua só com dado da própria empresa", async () => {
    const { client, consultasSemOrg } = bancoEmMemoria(tabelas());
    const r = await carregarResumoDasReguas(client, ORG, ponteiros, t);

    expect(r[P1]).toEqual({
      gatilho: "Quando um negócio entra na etapa «Proposta»",
      tentativas: 3,
      agentes: ["Clara"],
      retomadas: 5,
      responderam: 2,
      pararam: 1,
    });
    expect(consultasSemOrg).toEqual([]);
  });

  it("régua sem versão ativa, sem agente e sem inscrição não afirma nada a mais", async () => {
    const { client } = bancoEmMemoria(tabelas());
    const r = await carregarResumoDasReguas(client, ORG, ponteiros, t);
    expect(r[P2]).toEqual({
      gatilho: "Manual, quando alguém inscreve o contato",
      tentativas: null,
      agentes: [],
      retomadas: 0,
      responderam: 0,
      pararam: 0,
    });
  });

  it("agente com follow-up desligado não conta como vinculado", async () => {
    const dados = tabelas();
    dados.ai_agent_versions = [
      { organization_id: ORG, status: "published", agent_id: AG, followup: { enabled: false, flow_pointer_ids: [P1] } },
    ];
    const { client } = bancoEmMemoria(dados);
    const r = await carregarResumoDasReguas(client, ORG, ponteiros, t);
    expect(r[P1]?.agentes).toEqual([]);
  });

  it("sem réguas não consulta nada", async () => {
    const { client } = bancoEmMemoria({});
    expect(await carregarResumoDasReguas(client, ORG, [], t)).toEqual({});
  });
});

describe("contarFilaPendente", () => {
  it("soma inscrições vivas e promessas agendadas da própria empresa", async () => {
    const { client, consultasSemOrg } = bancoEmMemoria({
      followup_enrollments: [
        enrollment(ORG, P1, { status: "active" }),
        enrollment(ORG, P1, { status: "waiting_reply" }),
        enrollment(ORG, P1, { status: "dormente" }),
        enrollment(ORG, P1, { status: "completed" }),
        enrollment(ORG, P1, { status: "dead" }),
        enrollment(ORG, P1, { status: "active", lane: "automacao" }),
        enrollment(OUTRA, P1, { status: "active" }),
      ],
      cron_jobs: [
        { organization_id: ORG, kind: "at", job_kind: "followup_turn", enabled: true, cancelled_at: null },
        { organization_id: ORG, kind: "at", job_kind: "followup_turn", enabled: true, cancelled_at: "2026-11-01" },
        { organization_id: ORG, kind: "at", job_kind: "followup_turn", enabled: false, cancelled_at: null },
        { organization_id: OUTRA, kind: "at", job_kind: "followup_turn", enabled: true, cancelled_at: null },
      ],
    });
    expect(await contarFilaPendente(client, ORG)).toBe(4);
    expect(consultasSemOrg).toEqual([]);
  });

  it("fila vazia é zero", async () => {
    const { client } = bancoEmMemoria({});
    expect(await contarFilaPendente(client, ORG)).toBe(0);
  });
});
