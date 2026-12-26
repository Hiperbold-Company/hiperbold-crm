/**
 * `crm_list_appointments` pela chave de integração: o compromisso de contato pessoal não sai na página, e sem
 * conseguir conferir quem é pessoal nada sai. A pessoa e a IA do próprio CRM listam como antes.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const { lista } = vi.hoisted(() => ({ lista: vi.fn() }));
vi.mock("@/lib/agenda/consulta", async (original) => ({
  ...((await original()) as object),
  listaAgendamentos: lista,
}));
vi.mock("@/lib/mcp/tools/_users", () => ({ resolveUserNames: async () => new Map() }));

import type { HandlerCtx } from "@/lib/api/handlers/types";
import { crmListAppointments } from "@/lib/mcp/tools/agendamento";

const CHAVE = { type: "api_token", id: "t1", role: "manager" } as HandlerCtx["actor"];
const PESSOA = { type: "user", id: "u1", role: "admin" } as HandlerCtx["actor"];

const compromisso = (id: string, contatoId: string | null) => ({
  id, titulo: "Consulta", iniciaEm: "2027-10-01T13:00:00Z", terminaEm: "2027-10-01T13:30:00Z",
  fuso: "America/Sao_Paulo", situacao: "confirmed", donoId: null, contatoId, contatoNome: contatoId,
});

let conferenciaFalha = false;
const filtros: unknown[][] = [];
const supabase = {
  from: () => {
    const q = {
      select: () => q,
      eq: (...a: unknown[]) => (filtros.push(a), q),
      in: async (_c: string, ids: string[]) =>
        conferenciaFalha
          ? { data: null, error: { message: "caiu" } }
          : { data: ids.filter((i) => i === "pessoal").map((id) => ({ id })), error: null },
    };
    return q;
  },
};

const listar = async (actor: HandlerCtx["actor"]) =>
  (await crmListAppointments.handler(
    { de: "2027-10-01T00:00:00Z", ate: "2027-10-31T00:00:00Z" } as never,
    { supabase, organizationId: "org", actor, requestId: "r", role: "admin" } as never,
  )) as { compromissos: { id: string }[]; proximo: string | null };

beforeEach(() => {
  conferenciaFalha = false;
  filtros.length = 0;
  lista.mockResolvedValue({
    ok: true,
    agendamentos: [compromisso("a", "comum"), compromisso("b", "pessoal"), compromisso("c", null)],
    proximo: "cursor",
  });
});

describe("lista de compromissos e contato pessoal", () => {
  it("a chave não vê o do contato pessoal, vê o sem contato, e o cursor segue", async () => {
    const r = await listar(CHAVE);
    expect(r.compromissos.map((c) => c.id)).toEqual(["a", "c"]);
    expect(r.proximo).toBe("cursor");
    expect(filtros).toEqual([["organization_id", "org"], ["is_personal", true]]);
  });

  it("a pessoa vê todos", async () => {
    expect((await listar(PESSOA)).compromissos.map((c) => c.id)).toEqual(["a", "b", "c"]);
  });

  it("sem conferir quem é pessoal, a chave não recebe a lista", async () => {
    conferenciaFalha = true;
    const r = await listar(CHAVE);
    expect(r).toMatchObject({ compromissos: [], motivo: "erro_interno" });
    expect(JSON.stringify(r)).not.toContain("caiu");
  });
});
