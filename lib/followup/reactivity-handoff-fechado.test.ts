/**
 * `ai.handoff_resolved` retoma o follow-up pausado do contato DA CONVERSA do
 * evento, nunca o do `payload.contact_id` (1076, defesa em profundidade).
 *
 * Cenário que motivou: um atendente emite `ai.handoff_resolved` com a conversa
 * DELE e o `contact_id` de um cliente em atendimento humano com um colega; se o
 * consumidor preferisse o payload, o follow-up desse cliente voltaria a enviar.
 * O banco já recusa a combinação para quem tem login; este teste mede o
 * consumidor sozinho.
 */

import { describe, expect, it } from "vitest";

import { applyReactivityEvent, type LiveEnrollmentRef, type ReactivityAdminClient } from "./reactivity";
import type { EventRow } from "@/lib/event-log/dispatcher";

const ORG = "11111111-1111-4111-8111-111111111111";
const CONVERSA = "44444444-4444-4444-8444-444444444444";
const CONTATO_DA_CONVERSA = "22222222-2222-4222-8222-222222222222";
const CONTATO_DO_COLEGA = "55555555-5555-4555-8555-555555555555";
const AGORA = "2026-12-02T12:00:00.000Z";

function montarDb(): { db: ReactivityAdminClient; retomadas: string[]; consultados: string[] } {
  const retomadas: string[] = [];
  const consultados: string[] = [];
  const pausadaDe = (contato: string): LiveEnrollmentRef => ({
    id: `enr-${contato}`,
    status: "paused_handoff",
    current_node_id: "w1",
    steps_taken: 1,
    pointer_id: "ptr-1",
    handoff_policy: "pause",
    trigger_config: null,
  });
  const db: ReactivityAdminClient = {
    async loadConversationContactId(_org, conversa) {
      return conversa === CONVERSA ? CONTATO_DA_CONVERSA : null;
    },
    async loadContactBlocked() {
      return false;
    },
    async loadLiveEnrollmentsForContact(_org, contato) {
      consultados.push(contato);
      return [pausadaDe(contato)];
    },
    async insertEnrollmentEvent() {
      return { inserted: true };
    },
    async updateEnrollment(id, _org, patch) {
      if (patch.status === "active") retomadas.push(id);
    },
    async agoraNoBanco() {
      return AGORA;
    },
  };
  return { db, retomadas, consultados };
}

function handoffFechado(payload: Record<string, unknown>): EventRow {
  return {
    id: "33333333-3333-4333-8333-333333333333",
    organization_id: ORG,
    event_type: "ai.handoff_resolved",
    entity_kind: "conversation",
    entity_id: CONVERSA,
    payload,
    metadata: {},
    consumed_by: [],
    attempts: 0,
  };
}

describe("ai.handoff_resolved — o contato sai da conversa do evento", () => {
  it("payload.contact_id de outro contato é ignorado: retoma só o contato da conversa", async () => {
    const { db, retomadas, consultados } = montarDb();
    const s = await applyReactivityEvent(
      db,
      () => new Date(AGORA),
      handoffFechado({ conversation_id: CONVERSA, contact_id: CONTATO_DO_COLEGA }),
    );
    expect(consultados).toEqual([CONTATO_DA_CONVERSA]);
    expect(retomadas).toEqual([`enr-${CONTATO_DA_CONVERSA}`]);
    expect(s.reacted).toBe(1);
  });

  it("CONTROLE: o emissor real (conversa + contato dela) retoma o contato da conversa", async () => {
    const { db, retomadas } = montarDb();
    await applyReactivityEvent(
      db,
      () => new Date(AGORA),
      handoffFechado({ conversation_id: CONVERSA, contact_id: CONTATO_DA_CONVERSA }),
    );
    expect(retomadas).toEqual([`enr-${CONTATO_DA_CONVERSA}`]);
  });

  it("sem conversa no payload, vale o payload.contact_id (emissor de servidor)", async () => {
    const { db, consultados } = montarDb();
    await applyReactivityEvent(db, () => new Date(AGORA), handoffFechado({ contact_id: CONTATO_DO_COLEGA }));
    expect(consultados).toEqual([CONTATO_DO_COLEGA]);
  });
});
