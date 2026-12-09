import { describe, expect, it } from "vitest";

import { createSupabaseSilenceSweepDb } from "./silence-sweep";

/**
 * `exige_resposta_da_equipe` (oficial #5883): a resposta da equipe só quita a
 * dívida depois de envelhecer o limiar inteiro.
 *
 * Caso real do oficial (07/12/2026): cliente calada há dias, a vendedora enfim
 * responde às 11:59, e o fluxo de silêncio entrava às 12:00 falando por cima
 * dela. Com o knob ligado, o silêncio que vale é o do cliente DEPOIS da nossa
 * resposta, não desde a última mensagem dele.
 *
 * Vigia a CONSULTA DE PRODUÇÃO (`createSupabaseSilenceSweepDb`), não um dublê do
 * adaptador: é nela que mora a régua do `respondido`.
 */
const AGORA = new Date("2026-11-03T12:00:00Z");
const MIN = 60_000;
const LIMIAR_MIN = 120;

function fakeSupabase(respostas: unknown[][]) {
  const proxy: Record<string, unknown> = new Proxy(
    {},
    {
      get(_t, prop) {
        if (prop === "then") return (ok: (v: unknown) => unknown) => ok({ data: respostas.shift() ?? [], error: null });
        return () => proxy;
      },
    },
  ) as Record<string, unknown>;
  return { from: () => proxy } as never;
}

const conversa = (contato: string, falouEm: string, respondidoEm: string | null) => ({
  id: `conv-${contato}`,
  service_revision: 1,
  current_demanda_id: null,
  demandas: null,
  status: "open",
  contact_id: contato,
  last_inbound_at: falouEm,
  last_outbound_at: respondidoEm,
  assignee_kind: null,
  bot_silenced_until: null,
  messages: [
    {
      organization_id: "org",
      contact_id: contato,
      conversation_id: `conv-${contato}`,
      service_revision: 1,
      demanda_id: null,
      demanda_revision: null,
      sent_at: falouEm,
    },
  ],
  contacts: { tags: [], is_blocked: false, ai_authorized_at: null, phone_number: null, force_human: false },
  sessao: { metadata: { ai_gate_mode: "open" } },
  organizations: { status: "active" },
});

describe("createSupabaseSilenceSweepDb — a resposta da equipe também tem de envelhecer", () => {
  it("resposta mais nova que o limiar não quita; a mais velha quita; sem resposta não quita", async () => {
    const diasAtras = new Date(AGORA.getTime() - 3 * 24 * 60 * MIN).toISOString();
    const client = fakeSupabase([
      [
        conversa("respondida-agora", diasAtras, new Date(AGORA.getTime() - 1 * MIN).toISOString()),
        conversa("respondida-antes", diasAtras, new Date(AGORA.getTime() - 3 * 60 * MIN).toISOString()),
        conversa("sem-resposta", diasAtras, null),
      ],
    ]);
    const db = createSupabaseSilenceSweepDb(client);
    const ids = await db.loadSilentContactIds(
      "org",
      new Date(AGORA.getTime() - LIMIAR_MIN * MIN).toISOString(),
      [],
    );
    expect(ids.sort()).toEqual(["respondida-agora", "respondida-antes", "sem-resposta"]);

    const semResposta = await db.loadContatosSemRespostaDaEquipe!("org", ids);
    expect([...semResposta].sort()).toEqual(["respondida-agora", "sem-resposta"]);
  });
});
