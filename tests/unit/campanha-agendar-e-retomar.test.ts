/**
 * Agendar e retomar (`lib/campanhas/acoes.ts`) — as regras do servidor que a
 * tela do assistente promete:
 *
 *  - agendar exige pelo menos 15 minutos de antecedência (422
 *    `campanha_agenda_invalida`), a mesma régua da tela;
 *  - agendar de novo o MESMO instante numa campanha já `scheduled` é 200
 *    idempotente (a tela repete o pedido depois de uma resposta perdida), sem
 *    escrever nada — inclusive quando faltam menos de 15 minutos;
 *  - retomar uma campanha pausada que tem `scheduled_at` no futuro volta a
 *    `scheduled`, em vez de começar a enviar na hora.
 *
 * O banco é um dublê que guarda cada UPDATE e os filtros dele: o que se mede é
 * o que a ação escreve, não como ela escreve.
 */
import { describe, expect, it } from "vitest";

import { agendarAcao, iniciarAcao, type CampanhaCarregada } from "@/lib/campanhas/acoes";

const AGORA = new Date("2026-12-04T15:00:00.000Z");
const minutos = (n: number) => new Date(AGORA.getTime() + n * 60_000);

function campanha(extra: Partial<CampanhaCarregada> = {}): CampanhaCarregada {
  return {
    id: "campanha-1",
    organization_id: "org-1",
    name: "Campanha",
    status: "ready",
    channel_session_id: "canal-1",
    message_body: "Olá {{nome}}",
    base_legal: "consent",
    lia_ref: null,
    audience_filter: null,
    audience_version: 1,
    content_version: 1,
    scheduled_at: null,
    intervalo_segundos: null,
    janela_inicio_hora: null,
    janela_fim_hora: null,
    teto_diario: null,
    teto_horario: null,
    description: null,
    message_mode: "text",
    provider_template_name: null,
    provider_template_language: null,
    provider_template_variables: null,
    velocidade: "gradual",
    split_messages: false,
    ...extra,
  };
}

function banco(elegiveis = 3) {
  const updates: Array<{ payload: Record<string, unknown>; filtros: Array<[string, unknown]> }> = [];
  const admin = {
    from: (tabela: string) => {
      if (tabela === "campaign_recipients") {
        return {
          select: () => ({ eq: () => ({ eq: async () => ({ count: elegiveis, data: null, error: null }) }) }),
        };
      }
      if (tabela === "campaigns") {
        return {
          update: (payload: Record<string, unknown>) => {
            const filtros: Array<[string, unknown]> = [];
            updates.push({ payload, filtros });
            const q = {
              eq: (c: string, v: unknown) => (filtros.push([c, v]), q),
              select: async () => ({ data: [{ id: "campanha-1" }], error: null }),
            };
            return q;
          },
        };
      }
      throw new Error(`tabela não esperada: ${tabela}`);
    },
  };
  return { admin: admin as never, updates };
}

describe("agendarAcao: 15 minutos de antecedência", () => {
  it("menos de 15 minutos: 422 campanha_agenda_invalida, nada é escrito", async () => {
    const { admin, updates } = banco();
    const r = await agendarAcao(admin, campanha(), minutos(14), AGORA);
    expect(r).toMatchObject({
      ok: false,
      codigo: "campanha_agenda_invalida",
      status: 422,
      mensagem: "Agende com pelo menos 15 minutos de antecedência.",
    });
    expect(updates).toEqual([]);
  });

  it("exatamente 15 minutos: agenda", async () => {
    const { admin, updates } = banco();
    const r = await agendarAcao(admin, campanha(), minutos(15), AGORA);
    expect(r).toEqual({ ok: true });
    expect(updates).toHaveLength(1);
    expect(updates[0]!.payload).toMatchObject({ status: "scheduled", scheduled_at: minutos(15).toISOString() });
    expect(updates[0]!.filtros).toContainEqual(["status", "ready"]);
  });

  it("data no passado continua recusada", async () => {
    const { admin, updates } = banco();
    const r = await agendarAcao(admin, campanha(), minutos(-1), AGORA);
    expect(r).toMatchObject({ ok: false, codigo: "campanha_agenda_invalida", status: 422 });
    expect(updates).toEqual([]);
  });
});

describe("agendarAcao: repetição idempotente", () => {
  it("⭐ já `scheduled` no MESMO instante (formato do PostgREST): 200 sem escrever, mesmo a menos de 15 min", async () => {
    const { admin, updates } = banco();
    const quando = minutos(10);
    const r = await agendarAcao(
      admin,
      // O banco devolve `+00:00`; a tela manda `Z`. O instante é o mesmo.
      campanha({ status: "scheduled", scheduled_at: quando.toISOString().replace("Z", "+00:00") }),
      quando,
      AGORA,
    );
    expect(r).toEqual({ ok: true, repetida: true });
    expect(updates).toEqual([]);
  });

  it("já `scheduled` em OUTRO instante: continua recusado (não é repetição)", async () => {
    const { admin, updates } = banco();
    const r = await agendarAcao(
      admin,
      campanha({ status: "scheduled", scheduled_at: minutos(60).toISOString() }),
      minutos(90),
      AGORA,
    );
    expect(r).toMatchObject({ ok: false, codigo: "campanha_estado_invalido", status: 409 });
    expect(updates).toEqual([]);
  });
});

describe("iniciarAcao: retomar a pausada que estava agendada", () => {
  it("⭐ pausada com scheduled_at no futuro: volta a `scheduled`, mantém a hora, não começa a enviar", async () => {
    const { admin, updates } = banco();
    const quando = minutos(120).toISOString();
    const r = await iniciarAcao(admin, campanha({ status: "paused", scheduled_at: quando }), AGORA);
    expect(r).toEqual({ ok: true, retomada: true, agendada: true });
    expect(updates).toHaveLength(1);
    const { payload, filtros } = updates[0]!;
    expect(payload.status).toBe("scheduled");
    expect(payload).not.toHaveProperty("started_at");
    // A hora marcada não é apagada (nem reescrita).
    expect(payload).not.toHaveProperty("scheduled_at");
    expect(payload).toMatchObject({ paused_at: null, failure_code: null });
    expect(filtros).toContainEqual(["status", "paused"]);
  });

  it("pausada com scheduled_at no passado: retoma enviando (running)", async () => {
    const { admin, updates } = banco();
    const r = await iniciarAcao(
      admin,
      campanha({ status: "paused", scheduled_at: minutos(-5).toISOString() }),
      AGORA,
    );
    expect(r).toEqual({ ok: true, retomada: true });
    expect(updates[0]!.payload).toMatchObject({ status: "running", scheduled_at: null });
  });

  it("`scheduled` com Iniciar agora: vai a running mesmo com a hora no futuro", async () => {
    const { admin, updates } = banco();
    const r = await iniciarAcao(
      admin,
      campanha({ status: "scheduled", scheduled_at: minutos(120).toISOString() }),
      AGORA,
    );
    expect(r).toEqual({ ok: true, retomada: false });
    expect(updates[0]!.payload).toMatchObject({ status: "running", scheduled_at: null });
  });
});
