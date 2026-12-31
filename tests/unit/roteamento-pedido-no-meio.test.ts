/**
 * Mensagem do cliente durante a distribuição (oficial #6020).
 *
 * `fn_request_channel_routing` alcança a linha em `processing` e o
 * `trg_event_log_touch` reescreve o `updated_at`. O fechamento cercado só por
 * `updated_at` não achava a linha: a conversa ficava parada até o reaper e a
 * marca do aviso de espera vencida se perdia.
 *
 * O dublê é um banco em memória (com o gatilho do `updated_at`); o worker, a
 * elegibilidade e o rodízio são os de verdade.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

type Linha = Record<string, unknown>;

const banco = vi.hoisted(() => ({
  tabelas: {} as Record<string, Record<string, unknown>[]>,
  rpcs: [] as { nome: string; args: Record<string, unknown> }[],
  relogio: 0,
  /** Roda uma vez, no meio do processamento (na leitura da organização). */
  noMeio: null as null | (() => void),
}));

function carimbo(): string {
  banco.relogio += 1;
  return new Date(Date.UTC(2026, 11, 21, 15, 0, 0) + banco.relogio).toISOString();
}

const ler = (linha: Linha, coluna: string): unknown =>
  coluna.split(".").reduce<unknown>((v, k) => (v as Linha | undefined)?.[k], linha);

function consulta(tabela: string) {
  const filtros: ((l: Linha) => boolean)[] = [];
  let valores: Linha | null = null;
  let ordem: { col: string; asc: boolean } | null = null;
  const rodar = () => {
    if (tabela === "organizations" && banco.noMeio) {
      const f = banco.noMeio;
      banco.noMeio = null;
      f();
    }
    let linhas = (banco.tabelas[tabela] ?? []).filter((l) => filtros.every((f) => f(l)));
    if (valores) {
      for (const l of linhas) {
        Object.assign(l, valores);
        if (tabela === "event_log") l.updated_at = carimbo(); // trg_event_log_touch
      }
    }
    if (ordem) {
      const { col, asc } = ordem;
      linhas = [...linhas].sort((a, b) => String(a[col]).localeCompare(String(b[col])) * (asc ? 1 : -1));
    }
    return { data: linhas.map((l) => structuredClone(l)), error: null };
  };
  const c = {
    select: () => c,
    update: (v: Linha) => ((valores = v), c),
    eq: (col: string, v: unknown) => (filtros.push((l) => ler(l, col) === v), c),
    in: (col: string, v: unknown[]) => (filtros.push((l) => v.includes(ler(l, col))), c),
    is: (col: string, v: unknown) => (filtros.push((l) => (ler(l, col) ?? null) === v), c),
    lte: (col: string, v: string) => (filtros.push((l) => String(ler(l, col)) <= v), c),
    or: () => c,
    order: (col: string, o?: { ascending?: boolean }) => ((ordem = { col, asc: o?.ascending !== false }), c),
    limit: () => c,
    maybeSingle: async () => {
      const r = rodar();
      return { data: r.data[0] ?? null, error: null };
    },
    then: (ok: (r: unknown) => unknown, falha?: (e: unknown) => unknown) =>
      Promise.resolve(rodar()).then(ok, falha),
  };
  return c;
}

vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => ({
    from: consulta,
    rpc: async (nome: string, args: Record<string, unknown>) => {
      banco.rpcs.push({ nome, args });
      if (nome === "fn_channel_routing_claim") {
        const conversa = banco.tabelas.conversations!.find((c) => c.id === args.p_conversation)!;
        conversa.assigned_to_user_id = args.p_user;
        banco.tabelas.conversation_assignment_events!.push({
          organization_id: args.p_org,
          to_user_id: args.p_user,
          created_at: carimbo(),
          conversations: { organization_id: args.p_org, channel_session_id: args.p_channel },
        });
        return { data: "assigned", error: null };
      }
      return { data: null, error: null };
    },
  }),
}));

import { runRoutingWorker } from "@/lib/routing/worker";

const ORG = "11111111-1111-4111-8111-111111111111";
const CANAL = "22222222-2222-4222-8222-222222222222";
const CONVERSA = "33333333-3333-4333-8333-333333333333";
const CONTATO = "44444444-4444-4444-8444-444444444444";
const EVENTO = "55555555-5555-4555-8555-555555555555";
const PESSOAS = ["a", "b", "c", "d"];
const AGORA = new Date("2026-12-21T15:00:00.000Z");

beforeEach(() => {
  banco.rpcs = [];
  banco.relogio = 0;
  banco.noMeio = null;
  banco.tabelas = {
    event_log: [
      {
        id: EVENTO,
        organization_id: ORG,
        event_type: "conversation.routing_requested",
        status: "pending",
        payload: { organization_id: ORG, conversation_id: CONVERSA },
        metadata: {},
        consumed_by: [],
        attempts: 0,
        next_attempt_at: null,
        created_at: "2026-12-21T14:59:00.000Z",
        updated_at: "2026-12-21T14:59:00.000Z",
      },
    ],
    conversations: [
      {
        id: CONVERSA,
        organization_id: ORG,
        contact_id: CONTATO,
        channel_session_id: CANAL,
        assigned_to_user_id: null,
        status: "open",
        metadata: {},
        sector_id: null,
        last_inbound_at: null,
      },
    ],
    contacts: [{ id: CONTATO, organization_id: ORG, is_personal: false, contact_type: "cliente" }],
    organizations: [{ id: ORG, settings: { routing: { mode: "round_robin" } } }],
    channel_sessions: [{ id: CANAL, organization_id: ORG }],
    user_organizations: PESSOAS.map((u) => ({
      organization_id: ORG,
      user_id: u,
      revoked_at: null,
      role: "agent",
      recebe_atendimento: true,
    })),
    attendant_availability: PESSOAS.map((u) => ({
      organization_id: ORG,
      user_id: u,
      capacity: 50,
      schedule: {},
      is_available: true,
    })),
    // "c" é quem recebeu há mais tempo (nunca): a vez é dele.
    conversation_assignment_events: ["a", "b", "d"].map((u, i) => ({
      organization_id: ORG,
      to_user_id: u,
      created_at: `2026-12-20T1${i}:00:00.000Z`,
      conversations: { organization_id: ORG, channel_session_id: CANAL },
    })),
    agent_cases: [],
    channel_routing_policies: [],
    crm_leads: [],
  };
});

const evento = () => banco.tabelas.event_log![0]!;
const claims = () => banco.rpcs.filter((r) => r.nome === "fn_channel_routing_claim");
const avisos = () => banco.rpcs.filter((r) => r.nome === "fn_routing_unassigned_notice");
/** O que `fn_request_channel_routing` faz numa linha em `processing`: só o gatilho. */
const chegaMensagem = () => {
  evento().updated_at = carimbo();
};

describe("distribuição com mensagem chegando no meio", () => {
  it("sem mensagem no meio: entrega a quem é a vez e conclui, como sempre", async () => {
    await runRoutingWorker({ now: AGORA });
    expect(claims().map((c) => c.args.p_user)).toEqual(["c"]);
    expect(evento().status).toBe("done");
  });

  it("o rodízio entrega uma vez só, à mesma pessoa, e o pedido volta para a fila", async () => {
    banco.noMeio = chegaMensagem;
    await runRoutingWorker({ now: AGORA });
    expect(claims().map((c) => c.args.p_user)).toEqual(["c"]);
    expect(evento().status, "não pode ficar parado em processing").toBe("pending");
    expect(evento().consumed_by).toEqual([]);

    await runRoutingWorker({ now: new Date(AGORA.getTime() + 60_000) });
    expect(claims(), "a vez do rodízio não anda de novo").toHaveLength(1);
    expect(evento().status).toBe("done");
    expect((evento().metadata as Linha).outcome).toBe("skipped_already_assigned");
  });

  it("a marca do aviso de espera vencida sobrevive, e o aviso não repete", async () => {
    banco.tabelas.attendant_availability = [];
    evento().attempts = 1000;
    banco.noMeio = chegaMensagem;
    await runRoutingWorker({ now: AGORA });
    expect(avisos()).toHaveLength(1);
    expect(evento().status).toBe("pending");
    expect((evento().metadata as Linha).aviso_do_teto_em).toBeTruthy();
    expect(evento().attempts, "a tentativa sobre o estado velho não conta").toBe(1000);

    await runRoutingWorker({ now: new Date(AGORA.getTime() + 60_000) });
    expect(avisos()).toHaveLength(1);
  });

  it("evento que o reaper já devolveu não é fechado por este processamento", async () => {
    banco.noMeio = () => {
      Object.assign(evento(), { status: "processing", next_attempt_at: carimbo(), updated_at: carimbo() });
    };
    await runRoutingWorker({ now: AGORA });
    expect(evento().status).toBe("processing");
  });
});
