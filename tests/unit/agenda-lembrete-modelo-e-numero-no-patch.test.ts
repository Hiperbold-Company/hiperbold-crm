/**
 * PATCH de tipo de agendamento com SÓ o modelo ou SÓ o número do lembrete: o
 * outro vem do que está gravado, e o par incompatível é recusado.
 */
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const ORG = "org-1";
const TIPO = "00000000-0000-4000-8000-000000000001";
const NUM_A = "00000000-0000-4000-8000-00000000000a";
const NUM_B = "00000000-0000-4000-8000-00000000000b";
const MOD_A = "00000000-0000-4000-8000-0000000000aa";
const MOD_B = "00000000-0000-4000-8000-0000000000bb";

const banco = vi.hoisted(() => ({
  tabelas: {} as Record<string, Array<Record<string, unknown>>>,
  lidas: [] as string[],
}));

vi.mock("@/lib/impersonate/support", () => ({ requireSupportWrite: async () => null }));
vi.mock("@/lib/audit", () => ({ audit: vi.fn() }));
vi.mock("@/lib/api/auth-dual", () => ({
  resolveAuthDual: async () => ({ ok: true, organizationId: "org-1", actor: { type: "user", id: "u" } }),
  tetoDeEscritaDoToken: async () => null,
}));
vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => ({
    from: (tabela: string) => {
      const filtros: Array<[string, unknown]> = [];
      let escrita = false;
      const q = {
        select: () => {
          if (!escrita) banco.lidas.push(tabela);
          return q;
        },
        update: () => ((escrita = true), q),
        eq: (c: string, v: unknown) => (filtros.push([c, v]), q),
        maybeSingle: async () => ({
          data: banco.tabelas[tabela]?.find((l) => filtros.every(([c, v]) => l[c] === v)) ?? null,
          error: null,
        }),
      };
      return q;
    },
  }),
}));

import { PATCH } from "@/app/api/v1/agenda/tipos/route";

const patch = (corpo: Record<string, unknown>) =>
  PATCH(
    new NextRequest("http://x/api/v1/agenda/tipos", {
      method: "PATCH",
      body: JSON.stringify({ id: TIPO, ...corpo }),
    }),
  );

const numero = (id: string) => ({ id, organization_id: ORG, provider: "waha", archived_at: null, waba_id: null });
const modelo = (id: string, canal: string) => ({
  id, organization_id: ORG, channel_session_id: canal, waba_id: null, name: "lembrete", language: "pt_BR",
  parameter_format: "POSITIONAL", components: [{ type: "BODY", text: "Olá {{1}}" }],
});

beforeEach(() => {
  banco.lidas = [];
  banco.tabelas = {
    calendar_event_types: [
      { id: TIPO, organization_id: ORG, reminder_meta_template_id: MOD_A, reminder_channel_session_id: NUM_A },
    ],
    meta_templates: [modelo(MOD_A, NUM_A), modelo(MOD_B, NUM_B)],
    channel_sessions: [numero(NUM_A), numero(NUM_B)],
  };
});

const RECUSA = "O modelo escolhido é de outro número.";

describe("PATCH do lembrete com um campo só", () => {
  it.each([
    ["só o modelo, de outro número", { reminder_meta_template_id: MOD_B }],
    ["só o número, que não é o do modelo gravado", { reminder_channel_session_id: NUM_B }],
  ])("%s: recusa", async (_nome, corpo) => {
    const r = await patch(corpo);
    expect(r.status).toBe(422);
    expect((await r.json()).error.message).toContain(RECUSA);
  });

  it.each([
    ["só o modelo, do mesmo número", { reminder_meta_template_id: MOD_A }],
    ["só o número do modelo gravado", { reminder_channel_session_id: NUM_A }],
    ["o par novo completo", { reminder_meta_template_id: MOD_B, reminder_channel_session_id: NUM_B }],
    ["limpar o modelo e trocar o número", { reminder_meta_template_id: null, reminder_channel_session_id: NUM_B }],
  ])("%s: grava", async (_nome, corpo) => {
    expect((await patch(corpo)).status).toBe(200);
  });

  it("sem modelo nem número no pedido: nenhuma leitura a mais", async () => {
    expect((await patch({ name: "Consulta" })).status).toBe(200);
    expect(banco.lidas).toEqual([]);
  });
});
