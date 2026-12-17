/**
 * Reunião que veio do Calendly se remarca e se cancela LÁ (lib/calendly). Pelo
 * CRM — tela, API e ferramentas do agente, que passam pelo mesmo handler — a
 * remarcação e o cancelamento recebem 409 com a frase; registrar presença
 * continua.
 */
import { beforeEach, describe, expect, it } from "vitest";

import type { SupabaseClient } from "@supabase/supabase-js";

import type { HandlerCtx } from "@/lib/api/handlers/types";

const { alterarAgendamentoHandler, cancelarAgendamentoHandler, MENSAGEM_DA_REUNIAO_DO_CALENDLY } = await import(
  "@/app/api/v1/agenda/agendamentos/_handler"
);
const { ApiError } = await import("@/lib/api/types");

const ORG = "aaaaaaaa-3333-4000-8000-00000000000a";
const ID = "ffffffff-3333-4000-8000-00000000000f";
const USUARIO = "bbbbbbbb-3333-4000-8000-00000000000b";

const ctx = {
  organization_id: ORG,
  actor: { type: "user", id: USUARIO, role: "manager" },
  requestId: "req-calendly",
} as unknown as HandlerCtx;

let rpcs: string[];

function cliente(source: string, inicio: string): SupabaseClient {
  const linha = {
    id: ID,
    revision: 1,
    event_type_id: "cccccccc-3333-4000-8000-00000000000c",
    owner_user_id: USUARIO,
    contact_id: null,
    title: "Reunião",
    starts_at: inicio,
    ends_at: new Date(new Date(inicio).getTime() + 30 * 60_000).toISOString(),
    status: "confirmed",
    time_zone: "America/Sao_Paulo",
    service_occurrence_id: null,
    service_block: false,
    source,
  };
  const leitura = () => {
    const cadeia: Record<string, unknown> = {};
    for (const m of ["eq", "order", "limit", "in", "is", "not"]) cadeia[m] = () => cadeia;
    cadeia.maybeSingle = async () => ({ data: linha, error: null });
    cadeia.single = async () => ({ data: linha, error: null });
    return cadeia;
  };
  return {
    from: () => ({ select: () => leitura(), insert: () => ({ select: () => ({ single: async () => ({ data: {}, error: null }) }) }) }),
    rpc: async (name: string, args: Record<string, unknown>) => {
      rpcs.push(name);
      if (name === "fn_appointment_change") return { data: { ...linha, ...(args.p_patch as object), revision: 2 }, error: null };
      return { data: null, error: null };
    },
  } as unknown as SupabaseClient;
}

const futuro = () => new Date(Date.now() + 3 * 3_600_000).toISOString();
const passado = () => new Date(Date.now() - 3 * 3_600_000).toISOString();

async function erroDe(p: Promise<unknown>) {
  try {
    await p;
  } catch (e) {
    return e as InstanceType<typeof ApiError>;
  }
  throw new Error("esperava recusa");
}

beforeEach(() => {
  rpcs = [];
});

describe("reunião do Calendly no CRM", () => {
  it("remarcar recusa com 409 e a frase, sem tocar no banco", async () => {
    const e = await erroDe(
      alterarAgendamentoHandler(cliente("calendly", futuro()), ctx, { id: ID, starts_at: new Date(Date.now() + 50 * 3_600_000).toISOString() }),
    );
    expect(e.status).toBe(409);
    expect(e.code).toBe("agenda_reuniao_do_calendly");
    expect(e.message).toBe(MENSAGEM_DA_REUNIAO_DO_CALENDLY);
    expect(rpcs).not.toContain("fn_appointment_change");
  });

  it("cancelar recusa com 409, sem tocar no banco", async () => {
    const e = await erroDe(cancelarAgendamentoHandler(cliente("calendly", futuro()), ctx, { id: ID, reason: "x" }));
    expect(e.status).toBe(409);
    expect(rpcs).not.toContain("fn_appointment_change");
  });

  it("registrar presença continua permitido", async () => {
    const r = await alterarAgendamentoHandler(cliente("calendly", passado()), ctx, { id: ID, status: "completed" });
    expect(r.status).toBe("completed");
    expect(rpcs).toContain("fn_appointment_change");
  });

  it("compromisso do próprio CRM continua cancelável (controle)", async () => {
    const r = await cancelarAgendamentoHandler(cliente("ui", futuro()), ctx, { id: ID, reason: "cliente pediu" });
    expect(r.status).toBe("cancelled");
  });
});
