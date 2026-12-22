/**
 * A RESPOSTA DA EQUIPE AO CASO NÃO É DESCARTADA SÓ PORQUE A DEMANDA FOI EDITADA
 * (porte do oficial #5336/#6143).
 *
 * `demandas.revision` sobe quando alguém edita próximo passo, prazo, estado ou
 * desfecho (`fn_demanda_revision`). Isso NÃO troca o atendimento, mas a
 * fronteira comparava a revisão como snapshot: o `case_reply_turn` já
 * enfileirado morria com `StaleServiceBoundaryError` na entrada do worker, nas
 * guardas das ferramentas, em `sendTurnMessage` e no handler de envio — e o
 * cliente não recebia a resposta que a equipe escreveu.
 *
 * As duas metades, porque a régua decide quem envia:
 *   - `case_reply_turn` passa com a demanda EDITADA (mesmo ID, revisão maior);
 *   - todo outro tipo de job continua vetando a demanda editada (snapshot), e
 *     TODOS vetam demanda trocada, demanda fechada, conversa encerrada e
 *     atendimento novo.
 *
 * O banco é dublê (a pergunta é a régua, não o SQL); a prova com gatilhos reais
 * é do `test:db`.
 */
import { afterEach, describe, expect, it, vi } from "vitest";

import { sendMessageHandler } from "@/app/api/v1/messages/_handler";
import { sendTurnMessage } from "@/lib/agent-engine/edge/crm/send-message";
import type { HandlerCtx } from "@/lib/api/handlers/types";
import {
  StaleServiceBoundaryError,
  motivoDoCasoForaDaFronteira,
  type CurrentServiceBoundary,
  type ServiceBoundary,
} from "@/lib/atendimento/fronteira";
import {
  regraDaFronteiraDoJob,
  requireCurrentServiceBoundary,
  withServiceJob,
} from "@/lib/atendimento/fronteira-server";
import { assertServiceBoundarySupabase } from "@/lib/atendimento/origem";
import type { JobRow, Queryable } from "@/lib/agent-engine/queue/queue";
import type { SendMessageInput } from "@/lib/schemas";
import { criarDubleDoHandler } from "@/tests/helpers/duble-do-handler";

vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => ({ storage: { from: () => ({ createSignedUrl: vi.fn() }) } }),
}));
vi.mock("@/lib/audit", () => ({ audit: vi.fn(async () => {}) }));

const ORG = "11111111-1111-4111-8111-111111111111";
const CONV = "22222222-2222-4222-8222-222222222222";
const CONTACT = "33333333-3333-4333-8333-333333333333";
const SESSION = "44444444-4444-4444-8444-444444444444";
const DEMANDA = "55555555-5555-4555-8555-555555555555";
const OUTRA_DEMANDA = "66666666-6666-4666-8666-666666666666";

/** A fronteira fotografada quando a equipe respondeu o caso. */
const DO_JOB: ServiceBoundary = {
  organization_id: ORG,
  contact_id: CONTACT,
  conversation_id: CONV,
  service_revision: 4,
  demanda_id: DEMANDA,
  demanda_revision: 2,
};
const ATUAL_IGUAL: CurrentServiceBoundary = { ...DO_JOB, status: "open", demanda_fechada_em: null };

/** Os estados do mundo no momento do envio. */
const CENARIOS: Record<string, CurrentServiceBoundary> = {
  editada: { ...ATUAL_IGUAL, demanda_revision: 3 },
  trocada: { ...ATUAL_IGUAL, demanda_id: OUTRA_DEMANDA, demanda_revision: 1 },
  fechada: { ...ATUAL_IGUAL, demanda_revision: 3, demanda_fechada_em: "2026-12-20T10:00:00Z" },
  encerrada: { ...ATUAL_IGUAL, status: "closed" },
  atendimento_novo: { ...ATUAL_IGUAL, service_revision: 5 },
};

const KINDS = [
  "case_reply_turn",
  "inbound_turn",
  "followup_turn",
  "operator_turn",
  "transactional_delivery",
  "approved_reply",
] as const;

/** Banco dublê: a fronteira lida é `atual()`; o turno do job está vigente. */
function bancoCom(atual: () => CurrentServiceBoundary, job?: { kind: string }) {
  return {
    query: async (sql: string) => {
      if (job && sql.includes("select payload,kind from job_queue"))
        return { rows: [{ kind: job.kind, payload: { service_boundary: DO_JOB } }] };
      if (sql.includes("from job_queue")) return { rows: [{ current: true }] };
      if (sql.includes("from conversations c")) return { rows: [atual()] };
      throw new Error(`passou da guarda: ${sql.replace(/\s+/g, " ").slice(0, 60)}`);
    },
  } as unknown as Queryable;
}

function jobDo(kind: string): JobRow {
  return {
    id: "job-caso-1",
    locked_by: "worker",
    claim_acquired_at: "2026-12-20T09:00:00Z",
    organization_id: ORG,
    contact_id: CONTACT,
    kind,
    payload: { service_boundary: DO_JOB, case_id: "caso-1", action: "resolved", body: "x" },
  } as unknown as JobRow;
}

async function veta(promessa: Promise<unknown>): Promise<boolean> {
  try {
    await promessa;
    return false;
  } catch (erro) {
    if (erro instanceof StaleServiceBoundaryError) return true;
    throw erro;
  }
}

describe("régua da fronteira por tipo de job", () => {
  it("só a resposta da equipe ao caso usa a régua estável", () => {
    expect(KINDS.map((k) => [k, regraDaFronteiraDoJob(k)])).toEqual([
      ["case_reply_turn", "caso"],
      ["inbound_turn", "snapshot"],
      ["followup_turn", "snapshot"],
      ["operator_turn", "snapshot"],
      ["transactional_delivery", "snapshot"],
      ["approved_reply", "snapshot"],
    ]);
    expect(regraDaFronteiraDoJob("")).toBe("snapshot");
  });

  it("motivoDoCasoForaDaFronteira: edição não é motivo; troca, fechamento e encerramento são", () => {
    expect(motivoDoCasoForaDaFronteira(DO_JOB, CENARIOS.editada!)).toBeNull();
    expect(motivoDoCasoForaDaFronteira(DO_JOB, CENARIOS.trocada!)).toBe("demanda_trocada");
    expect(motivoDoCasoForaDaFronteira(DO_JOB, CENARIOS.fechada!)).toBe("demanda_fechada");
    expect(motivoDoCasoForaDaFronteira(DO_JOB, CENARIOS.encerrada!)).toBe("atendimento_encerrado");
    expect(motivoDoCasoForaDaFronteira(DO_JOB, CENARIOS.atendimento_novo!)).toBe(
      "atendimento_trocado",
    );
    expect(motivoDoCasoForaDaFronteira(null, ATUAL_IGUAL)).toBe("sem_fronteira");
  });

  it("requireCurrentServiceBoundary sem régua continua snapshot (o padrão não mudou)", async () => {
    expect(await veta(requireCurrentServiceBoundary(bancoCom(() => CENARIOS.editada!), DO_JOB))).toBe(
      true,
    );
  });
});

describe("entrada do worker (withServiceJob), tipo × estado do mundo", () => {
  const esperado: Record<string, Record<string, boolean>> = Object.fromEntries(
    KINDS.map((k) => [
      k,
      {
        editada: k !== "case_reply_turn",
        trocada: true,
        fechada: true,
        encerrada: true,
        atendimento_novo: true,
      },
    ]),
  );
  for (const kind of KINDS) {
    for (const [cenario, atual] of Object.entries(CENARIOS)) {
      const vetado = esperado[kind]![cenario]!;
      it(`${kind} com demanda ${cenario}: ${vetado ? "veta" : "passa"}`, async () => {
        const rodou = vi.fn();
        expect(await veta(withServiceJob(bancoCom(() => atual), jobDo(kind), async () => rodou()))).toBe(
          vetado,
        );
        expect(rodou).toHaveBeenCalledTimes(vetado ? 0 : 1);
      });
    }
  }
  it("mundo igual ao do job: todos os tipos passam pela fronteira", async () => {
    // `followup_turn` entra ainda na guarda da agenda (`withAgendaEffect`), que
    // não é a pergunta deste arquivo; a fronteira dele já é medida na matriz acima.
    for (const kind of KINDS.filter((k) => k !== "followup_turn"))
      expect(await veta(withServiceJob(bancoCom(() => ATUAL_IGUAL), jobDo(kind), async () => {}))).toBe(
        false,
      );
  });
});

describe("guarda das ferramentas dentro do turno (guardServiceEffect pelo escopo)", () => {
  it("case_reply_turn: a demanda editada DURANTE o turno não veta a conferência seguinte", async () => {
    let atual = ATUAL_IGUAL;
    await withServiceJob(bancoCom(() => atual), jobDo("case_reply_turn"), async () => {
      atual = CENARIOS.editada!;
      // O handler confere a fronteira do escopo pela REST; aqui a conferência é a
      // mesma pergunta que a guarda das ferramentas faz.
      const { guardServiceEffect } = await import("@/lib/atendimento/fronteira-server");
      await guardServiceEffect();
    });
  });
  it("inbound_turn: a mesma edição durante o turno veta", async () => {
    let atual = ATUAL_IGUAL;
    const { guardServiceEffect } = await import("@/lib/atendimento/fronteira-server");
    expect(
      await veta(
        withServiceJob(bancoCom(() => atual), jobDo("inbound_turn"), async () => {
          atual = CENARIOS.editada!;
          await guardServiceEffect();
        }),
      ),
    ).toBe(true);
  });
});

describe("sendTurnMessage confere pela régua do job de origem", () => {
  const entrada = {
    tenantId: ORG,
    leadId: CONTACT,
    jobId: "job-caso-1",
    jobClaim: { worker_id: "worker", acquired_at: "2026-12-20T09:00:00Z" },
    seq: 1,
    conversationId: CONV,
    body: "Segue o orçamento revisado.",
  } as unknown as Parameters<typeof sendTurnMessage>[2];

  async function desfecho(kind: string, atual: CurrentServiceBoundary): Promise<string> {
    try {
      await sendTurnMessage(bancoCom(() => atual, { kind }), {} as never, entrada);
      return "sem erro";
    } catch (erro) {
      if (erro instanceof StaleServiceBoundaryError) return "vetado pela fronteira";
      return "passou da fronteira";
    }
  }

  it("case_reply_turn com demanda editada passa da fronteira", async () => {
    expect(await desfecho("case_reply_turn", CENARIOS.editada!)).not.toBe("vetado pela fronteira");
  });
  it("case_reply_turn com demanda trocada ou conversa encerrada continua vetado", async () => {
    expect(await desfecho("case_reply_turn", CENARIOS.trocada!)).toBe("vetado pela fronteira");
    expect(await desfecho("case_reply_turn", CENARIOS.encerrada!)).toBe("vetado pela fronteira");
  });
  it("inbound_turn e followup_turn com demanda editada continuam vetados", async () => {
    expect(await desfecho("inbound_turn", CENARIOS.editada!)).toBe("vetado pela fronteira");
    expect(await desfecho("followup_turn", CENARIOS.editada!)).toBe("vetado pela fronteira");
  });
});

describe("handler de envio (REST) dentro e fora do escopo do caso", () => {
  function handlerCom(atual: () => CurrentServiceBoundary) {
    return criarDubleDoHandler({
      conversation: {
        id: CONV,
        organization_id: ORG,
        contact_id: CONTACT,
        channel_session_id: SESSION,
        is_group: false,
        group_chat_id: null,
        contacts: { phone_number: "+5531999998888", wa_identity: null, wa_lid: null, is_blocked: false },
        channel_sessions: {
          provider: "waha",
          waha_session_name: "default",
          status: "WORKING",
          archived_at: null,
          metadata: {},
        },
      },
      rpcData: () => atual(),
    });
  }
  const ctx = (n: number): HandlerCtx => ({
    organization_id: ORG,
    actor: { type: "ai_agent", id: "agent-engine", role: "manager" },
    requestId: `req-${n}`,
    serviceBoundary: DO_JOB,
  });
  const bolha = { conversation_id: CONV, type: "text", body: "Segue o orçamento revisado." } as SendMessageInput;

  let postsAoCanal = 0;
  function canalNoAr() {
    postsAoCanal = 0;
    vi.stubEnv("WAHA_API_BASE_URL", "http://localhost:3030");
    vi.stubEnv("WAHA_API_KEY", "hash123");
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string | URL) => {
        if (String(url).includes("/api/sendText")) postsAoCanal += 1;
        return new Response(JSON.stringify({ id: { id: `3EB0${postsAoCanal}` } }), { status: 200 });
      }),
    );
  }
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it("case_reply_turn com demanda editada: a resposta sai pelo canal", async () => {
    canalNoAr();
    const { supabase, mensagens } = handlerCom(() => CENARIOS.editada!);
    await withServiceJob(bancoCom(() => CENARIOS.editada!), jobDo("case_reply_turn"), () =>
      sendMessageHandler(supabase, ctx(1), bolha),
    );
    expect(postsAoCanal).toBe(1);
    expect(mensagens.map((m) => m.body)).toEqual(["Segue o orçamento revisado."]);
  });

  it("inbound_turn com a mesma demanda editada: nada sai", async () => {
    canalNoAr();
    const { supabase } = handlerCom(() => CENARIOS.editada!);
    // A entrada do worker já veta; o handler é medido à parte logo abaixo.
    expect(
      await veta(
        withServiceJob(bancoCom(() => CENARIOS.editada!), jobDo("inbound_turn"), () =>
          sendMessageHandler(supabase, ctx(2), bolha),
        ),
      ),
    ).toBe(true);
    expect(postsAoCanal).toBe(0);
  });

  it("case_reply_turn com demanda trocada no envio: nada sai", async () => {
    canalNoAr();
    let atual = ATUAL_IGUAL;
    const { supabase } = handlerCom(() => atual);
    expect(
      await veta(
        withServiceJob(bancoCom(() => atual), jobDo("case_reply_turn"), async () => {
          atual = CENARIOS.trocada!;
          await sendMessageHandler(supabase, ctx(3), bolha);
        }),
      ),
    ).toBe(true);
    expect(postsAoCanal).toBe(0);
  });

  it("fora do escopo de um job, a conferência da REST continua snapshot", async () => {
    const { supabase } = handlerCom(() => CENARIOS.editada!);
    expect(await veta(assertServiceBoundarySupabase(supabase, DO_JOB))).toBe(true);
  });

  it("no escopo do caso, outra fronteira (não a do job) continua snapshot", async () => {
    const outra: ServiceBoundary = { ...DO_JOB, service_revision: 4, demanda_revision: 1 };
    const { supabase } = handlerCom(() => ({ ...ATUAL_IGUAL, demanda_revision: 2 }));
    await withServiceJob(bancoCom(() => ATUAL_IGUAL), jobDo("case_reply_turn"), async () => {
      expect(await veta(assertServiceBoundarySupabase(supabase, outra))).toBe(true);
    });
  });
});
