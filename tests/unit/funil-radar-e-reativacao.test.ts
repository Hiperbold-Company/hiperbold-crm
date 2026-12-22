import { describe, expect, it, vi } from "vitest";

import { carregaRadarDeRisco } from "@/lib/leads/radar-de-risco";
import { venceReativacoes } from "@/lib/leads/reactivation";
import { calculaBucketsAtuais } from "@/lib/leads/risk-seed";
import { observaTravessias } from "@/lib/leads/risk-worker";

import { bancoEmMemoria } from "../helpers/banco-com-corte";

vi.mock("@/lib/leads/activity-emitter", () => ({ emitLeadActivity: async () => ({ ok: true }) }));
vi.mock("@/lib/logger", () => ({
  logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() },
}));

const ORG = "org";
const AGORA = new Date("2026-12-21T12:00:00Z");
const haHoras = (h: number) => new Date(AGORA.getTime() - h * 3_600_000).toISOString();
const id = (i: number) => `lead-${String(i).padStart(5, "0")}`;

function negocio(i: number, extra: Record<string, unknown> = {}) {
  return {
    id: id(i),
    organization_id: ORG,
    status: "open",
    title: `Negócio ${i}`,
    stage_id: "etapa",
    contact_id: null,
    owner_agent_id: null,
    pipeline_id: "funil",
    last_activity_at: haHoras(1),
    created_at: haHoras(500),
    ...extra,
  };
}

describe("radar com mais de 1.000 negócios abertos", () => {
  it("avalia todos os negócios", async () => {
    const { cliente } = bancoEmMemoria({
      crm_leads: Array.from({ length: 1700 }, (_, i) => negocio(i)),
    });
    const estados = await calculaBucketsAtuais(cliente as never, ORG, AGORA);
    expect(estados).toHaveLength(1700);
  });

  it("não regrava como novo o que já está gravado além do milésimo", async () => {
    const { cliente } = bancoEmMemoria({
      crm_leads: Array.from({ length: 1700 }, (_, i) => negocio(i)),
      crm_lead_risk_states: Array.from({ length: 1700 }, (_, i) => ({
        lead_id: id(i),
        organization_id: ORG,
        bucket: "em_dia",
      })),
    });
    const r = await observaTravessias(cliente as never, ORG, AGORA);
    expect(r.avaliados).toBe(1700);
    expect(r.travessias).toBe(0);
  });

  it("a primeira observação de negócio já parado só registra; a travessia seguinte é que avisa", async () => {
    const parado = { last_activity_at: haHoras(3000), created_at: haHoras(3000) };
    const primeira = bancoEmMemoria({ crm_leads: [negocio(1, parado)] });
    const r = await observaTravessias(primeira.cliente as never, ORG, AGORA);
    expect(r).toMatchObject({ travessias: 1, silenciosas: 1, esfriaram: 0, propostas: 0 });

    const depois = bancoEmMemoria({
      crm_leads: [negocio(1, parado)],
      crm_lead_risk_states: [{ lead_id: id(1), organization_id: ORG, bucket: "em_dia" }],
    });
    expect(await observaTravessias(depois.cliente as never, ORG, AGORA)).toMatchObject({ esfriaram: 1 });
  });
});

const proposta = (lead: string, status: string, prazo: string) => ({
  id: `p-${lead}`,
  lead_id: lead,
  organization_id: ORG,
  status: "pending",
  expires_at: prazo,
  crm_leads: { contact_id: "c", status },
});

describe("sugestão de retomar contato", () => {
  it("encerra quando o negócio volta a andar", async () => {
    const { cliente, tabelas } = bancoEmMemoria({
      crm_leads: [negocio(1)],
      crm_lead_risk_states: [{ lead_id: id(1), organization_id: ORG, bucket: "em_risco" }],
      crm_lead_reactivations: [proposta(id(1), "open", haHoras(-48))],
    });
    await observaTravessias(cliente as never, ORG, AGORA);
    expect(tabelas.crm_lead_reactivations![0]!.status).toBe("expired");
  });

  it("vencida de negócio fechado não abre aviso na Central", async () => {
    const { cliente, tabelas } = bancoEmMemoria({
      crm_lead_reactivations: [proposta("a", "won", haHoras(1)), proposta("b", "lost", haHoras(1))],
    });
    const r = await venceReativacoes(cliente as never, ORG, AGORA);
    expect(r.vencidas).toBe(2);
    expect(tabelas.agent_inbox_items ?? []).toHaveLength(0);
  });

  it("o aviso conta só os negócios ainda abertos", async () => {
    const { cliente, tabelas } = bancoEmMemoria({
      crm_lead_reactivations: [proposta("a", "won", haHoras(1)), proposta("b", "open", haHoras(1))],
    });
    await venceReativacoes(cliente as never, ORG, AGORA);
    expect(tabelas.agent_inbox_items).toHaveLength(1);
    expect(tabelas.agent_inbox_items![0]).toMatchObject({
      title: "Decida sobre um negócio parado — a sugestão de retomar venceu",
      ref_kind: "lead",
      ref_id: "b",
      negocios: [{ id: "b" }],
    });
  });

  const avisoAberto = (negocios: unknown) => ({
    id: "aviso",
    organization_id: ORG,
    kind: "reactivation_expired",
    status: "open",
    title: "título gravado",
    negocios,
  });

  it("o aviso já aberto ganha os negócios novos ainda abertos, sem repetir", async () => {
    const { cliente, tabelas } = bancoEmMemoria({
      crm_lead_reactivations: [
        proposta("a", "open", haHoras(1)),
        proposta("b", "open", haHoras(1)),
        proposta("c", "won", haHoras(1)),
      ],
      agent_inbox_items: [avisoAberto([{ id: "a" }])],
    });
    await venceReativacoes(cliente as never, ORG, AGORA);
    expect(tabelas.agent_inbox_items).toHaveLength(1);
    expect(tabelas.agent_inbox_items![0]).toMatchObject({
      title: "Decida sobre 2 negócios parados — a sugestão de retomar venceu",
      ref_kind: "organization",
      ref_id: ORG,
      negocios: [{ id: "a" }, { id: "b" }],
    });
  });

  it("o aviso antigo, que não cita negócio, fica como está", async () => {
    const { cliente, tabelas } = bancoEmMemoria({
      crm_lead_reactivations: [proposta("b", "open", haHoras(1))],
      agent_inbox_items: [avisoAberto([])],
    });
    await venceReativacoes(cliente as never, ORG, AGORA);
    expect(tabelas.agent_inbox_items).toEqual([avisoAberto([])]);
  });
});

describe("radar com etapa de prazo curto", () => {
  const banco = () =>
    bancoEmMemoria({
      crm_stages: [{ id: "etapa", organization_id: ORG, expected_duration_hours: 2 }],
      crm_leads: [negocio(1, { last_activity_at: haHoras(5) })],
    }).cliente as never;

  it("mostra o negócio parado há menos de um dia", async () => {
    const radar = await carregaRadarDeRisco(banco(), { organizationId: ORG, now: AGORA });
    expect(radar.items.map((i) => i.id)).toEqual([id(1)]);
  });

  it("o piso pedido continua valendo", async () => {
    const radar = await carregaRadarDeRisco(banco(), {
      organizationId: ORG,
      now: AGORA,
      minHours: 168,
    });
    expect(radar.items).toEqual([]);
  });
});
