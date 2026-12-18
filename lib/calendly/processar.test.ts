import { randomUUID } from "node:crypto";

import { beforeEach, describe, expect, it, vi } from "vitest";

import { criarBancoEmMemoria, type Linha } from "../../tests/helpers/banco-em-memoria";

const laco = vi.hoisted(() => ({ chamadas: [] as Array<Record<string, unknown>> }));
vi.mock("@/lib/agenda/laco-do-compromisso", () => ({
  fecharOLaco: vi.fn(async (_db: unknown, ctx: { organization_id: string }, args: Record<string, unknown>) => {
    laco.chamadas.push({ org: ctx.organization_id, ...args });
  }),
}));
vi.mock("@/lib/audit", () => ({ audit: vi.fn(async () => undefined) }));

import type { ConfiguracaoDoCalendly } from "./configuracao";
import { convidadoSchema, type ConvidadoDoCalendly } from "./payload";
import { processarAvisoDoCalendly } from "./processar";

const ORG = "11111111-1111-4111-8111-111111111111";
const OUTRA = "22222222-2222-4222-8222-222222222222";
const TIPO = "33333333-3333-4333-8333-333333333333";
const PADRAO = "44444444-4444-4444-8444-444444444444";
const ANFITRIA = "55555555-5555-4555-8555-555555555555";
const ETAPA_AGENDAR = "66666666-6666-4666-8666-666666666666";
const ETAPA_CANCELAR = "77777777-7777-4777-8777-777777777777";

const config: ConfiguracaoDoCalendly = {
  calendly_user_uri: "https://api.calendly.com/users/U",
  calendly_org_uri: "https://api.calendly.com/organizations/O",
  calendly_email: "dona@empresa.com",
  webhook_uri: null,
  event_type_id: TIPO,
  owner_user_id: PADRAO,
  etapa_ao_agendar_id: ETAPA_AGENDAR,
  etapa_ao_cancelar_id: ETAPA_CANCELAR,
  importadas: 0,
};

function convidado(extra: Partial<Record<string, unknown>> = {}, reuniao: Partial<Record<string, unknown>> = {}): ConvidadoDoCalendly {
  return convidadoSchema.parse({
    uri: "https://api.calendly.com/scheduled_events/E1/invitees/I1",
    email: "Cliente@Exemplo.com",
    name: "Cliente Teste",
    timezone: "America/Sao_Paulo",
    questions_and_answers: [{ question: "Qual seu WhatsApp?", answer: "+55 (35) 99148-5627" }],
    scheduled_event: {
      uri: "https://api.calendly.com/scheduled_events/E1",
      name: "Reunião de diagnóstico",
      start_time: "2027-01-10T17:00:00.000000Z",
      end_time: "2027-01-10T17:30:00.000000Z",
      location: { type: "google_conference", join_url: "https://meet.google.com/abc-defg-hij" },
      event_memberships: [{ user_email: "anfitria@empresa.com" }],
      ...reuniao,
    },
    ...extra,
  });
}

function montarBanco(tabelas: Record<string, Linha[]> = {}) {
  const banco = criarBancoEmMemoria(
    {
      calendar_event_types: [
        { id: TIPO, organization_id: ORG, name: "Diagnóstico", location_kind: "google_meet", location_details: null, service_enabled: false },
      ],
      user_organizations: [
        { organization_id: ORG, user_id: PADRAO, revoked_at: null },
        { organization_id: ORG, user_id: ANFITRIA, revoked_at: null },
      ],
      contacts: [],
      calendar_appointments: [],
      ...tabelas,
    },
    {
      aoEscrever: {
        contacts: (modo, linhas) => {
          if (modo === "insert") for (const l of linhas) Object.assign(l, { id: randomUUID(), is_anonymized: false, is_merged_into: null, kind: "person" });
          return null;
        },
        calendar_appointments: (modo, linhas, patch) => {
          const todas = banco.tabelas.calendar_appointments!;
          const conflita = (l: Linha) =>
            l.external_ref != null &&
            todas.some((o) => o !== l && o.organization_id === l.organization_id && o.source === l.source && o.external_ref === l.external_ref);
          if (modo === "insert") {
            for (const l of linhas) {
              if (conflita(l)) return { code: "23505", message: 'duplicate key value violates unique constraint "calendar_appointments_external_ref_uniq"' };
              Object.assign(l, { id: randomUUID(), revision: 1 });
            }
          }
          if (modo === "update" && patch) for (const l of linhas) Object.assign(l, { revision: Number(l.revision) + 1 });
          return null;
        },
      },
      rpc: {
        fn_appointment_change: (args) => {
          const linha = banco.tabelas.calendar_appointments!.find((l) => l.id === args.p_id && l.organization_id === args.p_org);
          if (!linha) return { error: { message: "appointment_not_found" } };
          if (Number(linha.revision) !== Number(args.p_revision)) return { error: { message: "appointment_stale" } };
          if (simular.duplicataNoProximoRpc && linha.owner_user_id) {
            simular.duplicataNoProximoRpc = false;
            return { error: { code: "23505", message: 'duplicate key value violates unique constraint "calendar_appointments_sem_duplicata_idx"' } as never };
          }
          const patch = args.p_patch as Linha;
          Object.assign(linha, patch, { revision: Number(linha.revision) + 1 });
          if (patch.status === "cancelled") linha.cancelled_at = new Date().toISOString();
          return { data: { ...linha } };
        },
        // Espelho de `fn_calendly_dono` (migration 1261): anfitrião ativo pelo
        // e-mail, senão o padrão se ativo, senão nulo.
        fn_calendly_dono: (args) => {
          const ativos = banco.tabelas.user_organizations!.filter((m) => m.organization_id === args.p_org && m.revoked_at == null);
          const emails: Record<string, string> = { [ANFITRIA]: "anfitria@empresa.com", [PADRAO]: "padrao@empresa.com" };
          const pelo = ativos.find((m) => args.p_email && emails[m.user_id as string] === String(args.p_email).toLowerCase());
          const padrao = ativos.find((m) => m.user_id === args.p_padrao);
          return { data: (pelo ?? padrao)?.user_id ?? null };
        },
      },
    },
  );
  return { banco, db: banco as never };
}

const simular = { duplicataNoProximoRpc: false };

const ctx = (extra: Record<string, unknown> = {}) => ({ organizationId: ORG, config, requestId: "req-1", ...extra });

beforeEach(() => {
  laco.chamadas.length = 0;
  simular.duplicataNoProximoRpc = false;
});

describe("processarAvisoDoCalendly — criar", () => {
  it("cria contato novo, reunião confirmada com link de vídeo e dono pelo e-mail do anfitrião", async () => {
    const { banco, db } = montarBanco();
    const r = await processarAvisoDoCalendly(db, ctx(), "invitee.created", convidado());
    expect(r.acao).toBe("criada");
    const [contato] = banco.tabelas.contacts!;
    expect(contato).toMatchObject({ organization_id: ORG, email: "cliente@exemplo.com", phone_number: "+5535991485627", source: "calendly" });
    const [reuniao] = banco.tabelas.calendar_appointments!;
    expect(reuniao).toMatchObject({
      organization_id: ORG,
      source: "calendly",
      external_ref: "https://api.calendly.com/scheduled_events/E1/invitees/I1",
      status: "confirmed",
      owner_user_id: ANFITRIA,
      contact_id: contato!.id,
      location_kind: "video_link",
      meeting_url: "https://meet.google.com/abc-defg-hij",
      created_by_kind: "contact",
    });
    expect(String(reuniao!.notes)).toContain("Qual seu WhatsApp?");
    expect(laco.chamadas[0]).toMatchObject({ transicao: "confirmed", autor: "contact", etapaId: ETAPA_AGENDAR, emitirGatilho: true });
  });

  it("acha o contato existente pelo e-mail sem diferenciar maiúsculas", async () => {
    const { banco, db } = montarBanco({
      contacts: [{ id: "c-email", organization_id: ORG, email_normalized: "cliente@exemplo.com", is_anonymized: false, is_merged_into: null, kind: "person", created_at: "1" }],
    });
    await processarAvisoDoCalendly(db, ctx(), "invitee.created", convidado());
    expect(banco.tabelas.contacts).toHaveLength(1);
    expect(banco.tabelas.calendar_appointments![0]!.contact_id).toBe("c-email");
  });

  it("acha pelo telefone quando o e-mail não casa, e nunca usa contato de outra organização ou anonimizado", async () => {
    const { banco, db } = montarBanco({
      contacts: [
        { id: "c-outra", organization_id: OUTRA, email_normalized: "cliente@exemplo.com", phone_number: "+5535991485627", is_anonymized: false, is_merged_into: null, kind: "person", created_at: "1" },
        { id: "c-anon", organization_id: ORG, email_normalized: "cliente@exemplo.com", is_anonymized: true, is_merged_into: null, kind: "person", created_at: "1" },
        { id: "c-fone", organization_id: ORG, email_normalized: null, phone_number: "+5535991485627", is_anonymized: false, is_merged_into: null, kind: "person", created_at: "2" },
      ],
    });
    await processarAvisoDoCalendly(db, ctx(), "invitee.created", convidado());
    expect(banco.tabelas.calendar_appointments![0]!.contact_id).toBe("c-fone");
  });

  it("usa o responsável padrão quando o anfitrião não é da equipe", async () => {
    const { banco, db } = montarBanco();
    await processarAvisoDoCalendly(
      db,
      ctx(),
      "invitee.created",
      convidado({}, { event_memberships: [{ user_email: "alguem@fora.com" }] }),
    );
    expect(banco.tabelas.calendar_appointments![0]!.owner_user_id).toBe(PADRAO);
  });

  it("reentrega do mesmo aviso é idempotente: uma reunião, um laço", async () => {
    const { banco, db } = montarBanco();
    await processarAvisoDoCalendly(db, ctx(), "invitee.created", convidado());
    const r = await processarAvisoDoCalendly(db, ctx(), "invitee.created", convidado());
    expect(r.acao).toBe("ja_processada");
    expect(banco.tabelas.calendar_appointments).toHaveLength(1);
    expect(laco.chamadas).toHaveLength(1);
  });

  it("corrida que bate no índice único (23505 do external_ref) vira sucesso idempotente", async () => {
    const { banco, db } = montarBanco();
    // A outra entrega gravou entre a leitura e o INSERT: simulada por linha de outra origem lida depois.
    const original = banco.from.bind(banco);
    let primeiraLeitura = true;
    (banco as { from: typeof banco.from }).from = (t: string) => {
      const q = original(t);
      if (t === "calendar_appointments" && primeiraLeitura) {
        primeiraLeitura = false;
        banco.tabelas.calendar_appointments!.push({
          id: "ja",
          organization_id: ORG,
          source: "calendly",
          external_ref: "https://api.calendly.com/scheduled_events/E1/invitees/I1",
          status: "confirmed",
          revision: 1,
          _invisivel: true,
        });
        return q.eq("_invisivel", "nunca");
      }
      return q;
    };
    const r = await processarAvisoDoCalendly(db, ctx(), "invitee.created", convidado());
    expect(r).toEqual({ acao: "ja_processada", appointmentId: "ja" });
    expect(banco.tabelas.calendar_appointments).toHaveLength(1);
    expect(laco.chamadas).toHaveLength(0);
    // O contato que esta entrega criou não sobra duplicado.
    expect(banco.tabelas.contacts).toHaveLength(0);
  });

  it("a importação não emite gatilho de automação", async () => {
    const { db } = montarBanco();
    await processarAvisoDoCalendly(db, ctx({ importacao: true }), "invitee.created", convidado());
    expect(laco.chamadas[0]).toMatchObject({ emitirGatilho: false });
  });

  it("tipo de serviço com vagas é recusado sem gravar nada", async () => {
    const { banco, db } = montarBanco({
      calendar_event_types: [{ id: TIPO, organization_id: ORG, name: "Turma", location_kind: "in_person", service_enabled: true }],
    });
    const r = await processarAvisoDoCalendly(db, ctx(), "invitee.created", convidado());
    expect(r).toEqual({ acao: "ignorada", motivo: "tipo_de_servico" });
    expect(banco.tabelas.calendar_appointments).toHaveLength(0);
  });
});

describe("processarAvisoDoCalendly — remarcar e cancelar", () => {
  const NOVO = "https://api.calendly.com/scheduled_events/E2/invitees/I2";
  const remarcada = () =>
    convidado(
      { uri: NOVO, old_invitee: "https://api.calendly.com/scheduled_events/E1/invitees/I1" },
      { uri: "https://api.calendly.com/scheduled_events/E2", start_time: "2027-01-12T13:00:00Z", end_time: "2027-01-12T13:30:00Z" },
    );
  const cancelamentoDaRemarcacao = () => convidado({ rescheduled: true, new_invitee: NOVO, cancellation: { reason: "remarcou" } });

  it("created(old_invitee) depois do canceled(rescheduled): UMA reunião confirmada no novo horário, sem laço de cancelamento", async () => {
    const { banco, db } = montarBanco();
    await processarAvisoDoCalendly(db, ctx(), "invitee.created", convidado());
    const c = await processarAvisoDoCalendly(db, ctx(), "invitee.canceled", cancelamentoDaRemarcacao());
    expect(c).toEqual({ acao: "ignorada", motivo: "remarcacao" });
    const r = await processarAvisoDoCalendly(db, ctx(), "invitee.created", remarcada());
    expect(r.acao).toBe("remarcada");
    expect(banco.tabelas.calendar_appointments).toHaveLength(1);
    expect(banco.tabelas.calendar_appointments![0]).toMatchObject({
      status: "confirmed",
      external_ref: NOVO,
      starts_at: "2027-01-12T13:00:00.000Z",
    });
    expect(laco.chamadas.map((l) => l.transicao)).toEqual(["confirmed", "rescheduled"]);
    expect(laco.chamadas.some((l) => l.etapaId === ETAPA_CANCELAR)).toBe(false);
  });

  it("created(old_invitee) ANTES do canceled(rescheduled): converge igual", async () => {
    const { banco, db } = montarBanco();
    await processarAvisoDoCalendly(db, ctx(), "invitee.created", convidado());
    await processarAvisoDoCalendly(db, ctx(), "invitee.created", remarcada());
    const c = await processarAvisoDoCalendly(db, ctx(), "invitee.canceled", cancelamentoDaRemarcacao());
    expect(c.acao).toBe("ignorada");
    expect(banco.tabelas.calendar_appointments).toHaveLength(1);
    expect(banco.tabelas.calendar_appointments![0]).toMatchObject({ status: "confirmed", external_ref: NOVO });
    expect(laco.chamadas.map((l) => l.transicao)).toEqual(["confirmed", "rescheduled"]);
  });

  it("cancelamento de verdade cancela a reunião e leva o negócio para a etapa configurada", async () => {
    const { banco, db } = montarBanco();
    await processarAvisoDoCalendly(db, ctx(), "invitee.created", convidado());
    const r = await processarAvisoDoCalendly(
      db,
      ctx(),
      "invitee.canceled",
      convidado({ cancellation: { reason: "Não poderei ir", canceler_type: "invitee" } }),
    );
    expect(r.acao).toBe("cancelada");
    expect(banco.tabelas.calendar_appointments![0]).toMatchObject({ status: "cancelled", cancellation_reason: "Não poderei ir" });
    expect(laco.chamadas.at(-1)).toMatchObject({ transicao: "cancelled", etapaId: ETAPA_CANCELAR, autor: "contact" });
  });

  it("cancelamento de reunião que não existe é ignorado, e o de outra organização não alcança esta", async () => {
    const { banco, db } = montarBanco({
      calendar_appointments: [
        { id: "da-outra", organization_id: OUTRA, source: "calendly", external_ref: "https://api.calendly.com/scheduled_events/E1/invitees/I1", status: "confirmed", revision: 1 },
      ],
    });
    const r = await processarAvisoDoCalendly(db, ctx(), "invitee.canceled", convidado());
    expect(r).toEqual({ acao: "ignorada", motivo: "reuniao_inexistente" });
    expect(banco.tabelas.calendar_appointments![0]!.status).toBe("confirmed");
    expect(banco.chamadasRpc).toHaveLength(0);
  });
});

describe("processarAvisoDoCalendly — telefone, dono e contato", () => {
  it("telefone sem DDI (3198123456) não vira telefone de ninguém", async () => {
    const { banco, db } = montarBanco();
    await processarAvisoDoCalendly(
      db,
      ctx(),
      "invitee.created",
      convidado({ questions_and_answers: [{ question: "Telefone", answer: "3198123456" }] }),
    );
    expect(banco.tabelas.contacts![0]!.phone_number).toBeNull();
  });

  it("responsável padrão que saiu da empresa não vira dono: a reunião entra sem dono", async () => {
    const { banco, db } = montarBanco({
      user_organizations: [{ organization_id: ORG, user_id: PADRAO, revoked_at: "2026-12-01T00:00:00Z" }],
    });
    await processarAvisoDoCalendly(db, ctx(), "invitee.created", convidado({}, { event_memberships: [{ user_email: "alguem@fora.com" }] }));
    expect(banco.tabelas.calendar_appointments![0]!.owner_user_id).toBeNull();
  });

  it("e-mail que já é de um contato fundido liga a reunião ao contato em que ele foi fundido, sem 500", async () => {
    const { banco, db } = montarBanco({
      contacts: [
        { id: "c-velho", organization_id: ORG, email_normalized: "cliente@exemplo.com", is_anonymized: false, is_merged_into: "c-canonico", kind: "person", created_at: "1" },
        { id: "c-canonico", organization_id: ORG, email_normalized: null, is_anonymized: false, is_merged_into: null, kind: "person", created_at: "2" },
      ],
    });
    // O banco recusa o e-mail repetido, como o índice único faria.
    const original = banco.from.bind(banco);
    (banco as { from: typeof banco.from }).from = (t: string) => {
      const q = original(t);
      if (t === "contacts") {
        const ins = q.insert.bind(q);
        (q as { insert: typeof q.insert }).insert = (l) => {
          const linha = Array.isArray(l) ? l[0] : l;
          if (linha && (linha as Linha).email) {
            return { select: () => ({ single: async () => ({ data: null, error: { code: "23505", message: "dup" } }) }) } as never;
          }
          return ins(l);
        };
      }
      return q;
    };
    const r = await processarAvisoDoCalendly(db, ctx(), "invitee.created", convidado());
    expect(r.acao).toBe("criada");
    expect(banco.tabelas.calendar_appointments![0]!.contact_id).toBe("c-canonico");
  });
});

describe("processarAvisoDoCalendly — remarcação pela porta do núcleo e fora de ordem", () => {
  const NOVO = "https://api.calendly.com/scheduled_events/E2/invitees/I2";
  const ANTIGO = "https://api.calendly.com/scheduled_events/E1/invitees/I1";
  const remarcada = () =>
    convidado(
      { uri: NOVO, old_invitee: ANTIGO },
      { uri: "https://api.calendly.com/scheduled_events/E2", start_time: "2027-01-12T13:00:00Z", end_time: "2027-01-12T13:30:00Z" },
    );

  it("o horário novo passa por fn_appointment_change (follow-ups e avisos da revisão antiga)", async () => {
    const { banco, db } = montarBanco();
    await processarAvisoDoCalendly(db, ctx(), "invitee.created", convidado());
    await processarAvisoDoCalendly(db, ctx(), "invitee.created", remarcada());
    const chamada = banco.chamadasRpc.find((c) => c.nome === "fn_appointment_change");
    expect(chamada?.args.p_patch).toMatchObject({ starts_at: "2027-01-12T13:00:00.000Z", ends_at: "2027-01-12T13:30:00.000Z" });
    expect(banco.tabelas.calendar_appointments![0]).toMatchObject({ external_ref: NOVO, external_ref_anterior: ANTIGO });
  });

  it("remarcação que bate na duplicata do mesmo dono fica sem dono em vez de falhar", async () => {
    const { banco, db } = montarBanco();
    await processarAvisoDoCalendly(db, ctx(), "invitee.created", convidado());
    simular.duplicataNoProximoRpc = true;
    const r = await processarAvisoDoCalendly(db, ctx(), "invitee.created", remarcada());
    expect(r.acao).toBe("remarcada");
    expect(banco.tabelas.calendar_appointments![0]).toMatchObject({ owner_user_id: null, starts_at: "2027-01-12T13:00:00.000Z" });
  });

  it("created(novo) antes do created(antigo): o antigo atrasado não cria segunda reunião", async () => {
    const { banco, db } = montarBanco();
    const n = await processarAvisoDoCalendly(db, ctx(), "invitee.created", remarcada());
    expect(n.acao).toBe("criada");
    const velho = await processarAvisoDoCalendly(db, ctx(), "invitee.created", convidado());
    expect(velho.acao).toBe("ja_processada");
    expect(banco.tabelas.calendar_appointments).toHaveLength(1);
  });

  it("canceled(rescheduled) com as DUAS linhas vivas cancela a antiga sem laço de etapa", async () => {
    const { banco, db } = montarBanco({
      calendar_appointments: [
        { id: "antiga", organization_id: ORG, source: "calendly", external_ref: ANTIGO, status: "confirmed", revision: 1, contact_id: null },
        { id: "nova", organization_id: ORG, source: "calendly", external_ref: NOVO, status: "confirmed", revision: 1, contact_id: null },
      ],
    });
    const r = await processarAvisoDoCalendly(db, ctx(), "invitee.canceled", convidado({ rescheduled: true, new_invitee: NOVO }));
    expect(r).toEqual({ acao: "cancelada", appointmentId: "antiga" });
    expect(banco.tabelas.calendar_appointments!.find((l) => l.id === "antiga")!.status).toBe("cancelled");
    expect(banco.tabelas.calendar_appointments!.find((l) => l.id === "nova")!.status).toBe("confirmed");
    expect(laco.chamadas).toHaveLength(0);
  });
});

describe("processarAvisoDoCalendly — cancelamento e o negócio", () => {
  it("com OUTRA reunião futura do contato, o negócio não vai para a etapa de cancelamento", async () => {
    const { banco, db } = montarBanco();
    await processarAvisoDoCalendly(db, ctx(), "invitee.created", convidado());
    const contato = banco.tabelas.contacts![0]!.id;
    banco.tabelas.calendar_appointments!.push({
      id: "outra",
      organization_id: ORG,
      contact_id: contato,
      status: "confirmed",
      starts_at: "2099-01-01T10:00:00.000Z",
      source: "ui",
    });
    await processarAvisoDoCalendly(db, ctx(), "invitee.canceled", convidado());
    expect(laco.chamadas.at(-1)).toMatchObject({ transicao: "cancelled", moverEtapa: false });
  });

  it("move o negócio VINCULADO à reunião quando há vínculo aberto", async () => {
    const { banco, db } = montarBanco({ crm_leads: [{ id: "lead-vinculado", organization_id: ORG, status: "open" }] });
    await processarAvisoDoCalendly(db, ctx(), "invitee.created", convidado());
    const reuniao = banco.tabelas.calendar_appointments![0]!.id;
    banco.tabelas.crm_lead_links = [{ organization_id: ORG, target_kind: "appointment", target_id: reuniao, lead_id: "lead-vinculado" }];
    await processarAvisoDoCalendly(db, ctx(), "invitee.canceled", convidado());
    expect(laco.chamadas.at(-1)).toMatchObject({ leadId: "lead-vinculado", moverEtapa: true, etapaId: ETAPA_CANCELAR });
  });

  it("reunião de contato anonimizado: cancelar e remarcar são ignorados, sem laço", async () => {
    const { banco, db } = montarBanco({
      contacts: [{ id: "c-anon", organization_id: ORG, is_anonymized: true, is_merged_into: null, kind: "person" }],
      calendar_appointments: [
        { id: "r1", organization_id: ORG, source: "calendly", external_ref: "https://api.calendly.com/scheduled_events/E1/invitees/I1", status: "confirmed", revision: 1, contact_id: "c-anon" },
      ],
    });
    const c = await processarAvisoDoCalendly(db, ctx(), "invitee.canceled", convidado());
    expect(c).toEqual({ acao: "ignorada", motivo: "contato_anonimizado" });
    expect(banco.tabelas.calendar_appointments![0]!.status).toBe("confirmed");
    const r = await processarAvisoDoCalendly(
      db,
      ctx(),
      "invitee.created",
      convidado(
        { uri: "https://api.calendly.com/scheduled_events/E2/invitees/I2", old_invitee: "https://api.calendly.com/scheduled_events/E1/invitees/I1" },
        { start_time: "2027-01-12T13:00:00Z", end_time: "2027-01-12T13:30:00Z" },
      ),
    );
    expect(r).toEqual({ acao: "ignorada", motivo: "contato_anonimizado" });
    expect(laco.chamadas).toHaveLength(0);
  });
});
