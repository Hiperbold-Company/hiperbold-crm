/**
 * "Ligação recebida não atendida" nas AUTOMAÇÕES NOVAS (`kind: missed_call`).
 *
 * O evento é o que o worker de voz publica (`publicarLigacaoPerdida`:
 * `entity_kind = contact`, `entity_id` = o contato, `call_id` no payload). Mede:
 *   - o handler assina o evento e o gatilho casa;
 *   - o intervalo por contato (`repeat_after_hours`): inicia UMA vez, não
 *     repete dentro da janela, repete depois dela — a régua das Regras;
 *   - isolamento: a execução de outra organização não conta na janela, e a
 *     consulta real filtra `organization_id`;
 *   - ligação de número desconhecido (sem contato) não inicia nada.
 *
 * O banco é um falso EM MEMÓRIA na fronteira (`GatilhosDb`): o que se mede é a
 * decisão do handler. A consulta real (`createSupabaseGatilhosDb().execucaoDesde`)
 * é conferida pelos filtros que ela manda, não contra um Postgres.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { describe, expect, it } from "vitest";

import type { EventRow } from "@/lib/event-log/dispatcher";
import { EVENTO_LIGACAO_PERDIDA } from "@/lib/voip/evento-de-ligacao-perdida";

import {
  aplicarGatilhosDeAutomacao,
  createSupabaseGatilhosDb,
  EVENTOS_DOS_GATILHOS,
  type GatilhosDb,
} from "./gatilhos.handler";
import { automacaoTriggerSchema, GATILHO_EM_BRANCO, type AutomacaoTriggerConfig } from "./schemas";

const ORG_A = "00000000-0000-4000-8000-00000000000a";
const ORG_B = "00000000-0000-4000-8000-00000000000b";
const CONTATO = "30000000-0000-4000-8000-000000000001";
const CHAMADA = "80000000-0000-4000-8000-000000000001";
const HORA = 60 * 60 * 1000;

function ligacaoPerdida(org: string, contato: string | null = CONTATO): EventRow {
  return {
    id: `ev-${Math.random()}`,
    organization_id: org,
    event_type: EVENTO_LIGACAO_PERDIDA,
    entity_kind: "contact",
    entity_id: contato,
    payload: { contact_id: contato, call_id: CHAMADA, peer_phone: "+5511999990000", end_reason: "timeout" },
    metadata: { actor_kind: "system", source: "workers/voice-agent" },
    consumed_by: [],
    attempts: 0,
  };
}

function config(horas?: number): AutomacaoTriggerConfig {
  return {
    triggers: [{ kind: "missed_call", ...(horas !== undefined ? { repeat_after_hours: horas } : {}) }],
    reentry: { policy: "skip_if_running", cooldown_minutes: 0 },
  };
}

type Execucao = { org: string; pointer: string; contato: string; inicio: number };

/** Um banco falso com as execuções em memória e uma automação por organização. */
function banco(cfgPorOrg: Record<string, AutomacaoTriggerConfig>) {
  const execucoes: Execucao[] = [];
  let agora = Date.parse("2026-12-02T12:00:00Z");
  const fake: GatilhosDb = {
    automacoesAtivas: async (org) => (cfgPorOrg[org] ? [{ id: `ptr-${org}`, active_version_id: `v-${org}` }] : []),
    gatilhosDaVersao: async (org) => cfgPorOrg[org] ?? null,
    contatoDoNegocio: async () => null,
    contatoDoAgendamento: async () => null,
    contatoDaConversa: async () => null,
    conversaDeGrupo: async () => false,
    mensagemDaConversa: async () => null,
    respostaAAutomacaoNaConversa: async () => false,
    primeiraMensagemDaConversa: async () => true,
    humanoNaConversa: async () => false,
    fonteDeCaptacaoDaOrg: async () => false,
    identidadeDoComentarista: async () => null,
    contatoPelaIdentidade: async () => null,
    criarContatoDoComentarista: async () => null,
    modoLeitura: async () => false,
    comentarioDoInstagramNoPlano: async () => true,
    iniciar: async (input) => {
      execucoes.push({ org: input.organizationId, pointer: input.pointerId, contato: input.contactId, inicio: agora });
      return { resultado: "iniciada", enrollment_id: `enr-${execucoes.length}` };
    },
    execucaoDesde: async (org, pointer, contato, desde) =>
      execucoes.some((e) => e.org === org && e.pointer === pointer && e.contato === contato && e.inicio >= Date.parse(desde)),
  };
  return {
    fake,
    execucoes,
    avancar: (ms: number) => {
      agora += ms;
    },
    agora: () => new Date(agora),
  };
}

describe("gatilho de ligação perdida nas automações novas", () => {
  it("o handler assina o evento que o worker de voz publica", () => {
    expect(EVENTOS_DOS_GATILHOS).toContain(EVENTO_LIGACAO_PERDIDA);
  });

  it("schema: aceita 1..720 horas inteiras ou sem intervalo; recusa fora da régua; nasce com 24 h", () => {
    expect(automacaoTriggerSchema.safeParse({ kind: "missed_call" }).success).toBe(true);
    expect(automacaoTriggerSchema.safeParse({ kind: "missed_call", repeat_after_hours: 1 }).success).toBe(true);
    expect(automacaoTriggerSchema.safeParse({ kind: "missed_call", repeat_after_hours: 720 }).success).toBe(true);
    for (const ruim of [0, 721, 1.5, -3]) {
      expect(automacaoTriggerSchema.safeParse({ kind: "missed_call", repeat_after_hours: ruim }).success).toBe(false);
    }
    expect(GATILHO_EM_BRANCO.missed_call).toEqual({ kind: "missed_call", repeat_after_hours: 24 });
  });

  it("inicia uma vez, não repete dentro da janela e repete depois dela", async () => {
    const b = banco({ [ORG_A]: config(24) });
    expect((await aplicarGatilhosDeAutomacao(b.fake, ligacaoPerdida(ORG_A), b.agora())).iniciadas).toBe(1);
    expect(b.execucoes[0]).toMatchObject({ org: ORG_A, contato: CONTATO });

    b.avancar(23 * HORA);
    const dentro = await aplicarGatilhosDeAutomacao(b.fake, ligacaoPerdida(ORG_A), b.agora());
    expect(dentro).toMatchObject({ iniciadas: 0, ignoradas: 1 });

    b.avancar(2 * HORA);
    expect((await aplicarGatilhosDeAutomacao(b.fake, ligacaoPerdida(ORG_A), b.agora())).iniciadas).toBe(1);
    expect(b.execucoes).toHaveLength(2);
  });

  it("sem intervalo, cada evento inicia (quem decide a reentrada é o banco)", async () => {
    const b = banco({ [ORG_A]: config() });
    await aplicarGatilhosDeAutomacao(b.fake, ligacaoPerdida(ORG_A), b.agora());
    b.avancar(HORA);
    await aplicarGatilhosDeAutomacao(b.fake, ligacaoPerdida(ORG_A), b.agora());
    expect(b.execucoes).toHaveLength(2);
  });

  it("ligação de número sem contato no CRM não inicia nada", async () => {
    const b = banco({ [ORG_A]: config(24) });
    expect((await aplicarGatilhosDeAutomacao(b.fake, ligacaoPerdida(ORG_A, null), b.agora())).iniciadas).toBe(0);
    expect(b.execucoes).toHaveLength(0);
  });

  it("isolamento: a execução de outra organização não conta na janela, e cada uma só inicia a sua", async () => {
    const b = banco({ [ORG_A]: config(24), [ORG_B]: config(24) });
    await aplicarGatilhosDeAutomacao(b.fake, ligacaoPerdida(ORG_A), b.agora());
    b.avancar(HORA);
    expect((await aplicarGatilhosDeAutomacao(b.fake, ligacaoPerdida(ORG_B), b.agora())).iniciadas).toBe(1);
    expect(b.execucoes.map((e) => [e.org, e.pointer])).toEqual([
      [ORG_A, `ptr-${ORG_A}`],
      [ORG_B, `ptr-${ORG_B}`],
    ]);
  });

  it("a consulta real da janela filtra organização, automação, contato e data", async () => {
    const filtros: Array<[string, string, unknown]> = [];
    let tabela = "";
    const consulta = {
      select: () => consulta,
      eq: (c: string, v: unknown) => (filtros.push(["eq", c, v]), consulta),
      gte: (c: string, v: unknown) => (filtros.push(["gte", c, v]), consulta),
      limit: async () => ({ data: [{ id: "enr-1" }], error: null }),
    };
    const admin = { from: (t: string) => ((tabela = t), consulta) } as unknown as SupabaseClient;
    const desde = "2026-12-01T12:00:00.000Z";
    const achou = await createSupabaseGatilhosDb(admin).execucaoDesde!(ORG_A, "ptr-1", CONTATO, desde);
    expect(achou).toBe(true);
    expect(tabela).toBe("followup_enrollments");
    expect(filtros).toEqual(
      expect.arrayContaining([
        ["eq", "organization_id", ORG_A],
        ["eq", "pointer_id", "ptr-1"],
        ["eq", "contact_id", CONTATO],
        ["gte", "started_at", desde],
      ]),
    );
  });

  it("leitura da janela que falha deixa iniciar (fail-open, como nas Regras)", async () => {
    const consulta = {
      select: () => consulta,
      eq: () => consulta,
      gte: () => consulta,
      limit: async () => ({ data: null, error: { message: "timeout" } }),
    };
    const admin = { from: () => consulta } as unknown as SupabaseClient;
    expect(await createSupabaseGatilhosDb(admin).execucaoDesde!(ORG_A, "ptr-1", CONTATO, "2026-12-01T00:00:00Z")).toBe(
      false,
    );
  });
});
