import { beforeAll, describe, expect, it } from "vitest";

import { sql } from "./gov-helpers";
import { motivoDoErro } from "./psql-transporte";

/**
 * 1071 — evento de negócio pedido por login exige ENXERGAR o negócio.
 *
 * `emit_event` (e `fn_log_event`, que delega a ele) tem grant para
 * `authenticated`. A regra de papel diz que um agent pode emitir na
 * organização; não diz que ele vê aquele negócio. Numa empresa em modo `own`
 * (cada atendente vê só os próprios negócios), um agent emitia
 * `lead.stage_changed` para o negócio de um colega e disparava regra,
 * follow-up e mensagem. A régua é `fn_can_view_lead`, a mesma das policies de
 * `crm_leads`.
 *
 * Controles: o próprio negócio passa; gerente passa para qualquer negócio da
 * empresa; `service_role` passa; em empresa de visão ampla (`all`) o agent
 * emite como antes; e a emissão que nasce do GATILHO de `crm_leads` (na sessão
 * de quem escreveu) não é calada.
 *
 * Namespace próprio (dddddddd-…-1071) e organizações próprias: o seed
 * compartilhado (`GOV_ORG`) não é tocado.
 */

const ORG_OWN = "dddddddd-0000-4000-8000-000000001071";
const ORG_ALL = "dddddddd-0000-4000-8000-000000002071";
const ORG_OUTRA = "dddddddd-0000-4000-8000-000000003071";

const AGENT_A = "dddddddd-1111-4000-8000-000000001071";
const AGENT_B = "dddddddd-1111-4000-8000-000000002071";
const GERENTE = "dddddddd-1111-4000-8000-000000003071";
const AGENT_C = "dddddddd-1111-4000-8000-000000004071";
const AGENT_D = "dddddddd-1111-4000-8000-000000005071";
const ESTRANHO = "dddddddd-1111-4000-8000-000000006071";

const LEAD_A = "dddddddd-6666-4000-8000-000000001071";
const LEAD_B = "dddddddd-6666-4000-8000-000000002071";
const LEAD_D = "dddddddd-6666-4000-8000-000000003071";
const LEAD_OUTRA = "dddddddd-6666-4000-8000-000000004071";
/** UUID válido que não é negócio em organização nenhuma. */
const LEAD_INEXISTENTE = "dddddddd-6666-4000-8000-000000009071";

const APPT_A = "dddddddd-7777-4000-8000-000000001071";
const APPT_B = "dddddddd-7777-4000-8000-000000002071";
const APPT_OUTRA = "dddddddd-7777-4000-8000-000000003071";
/** Serviço coletivo sem profissional: compromisso sem dono, preso a uma ocorrência de serviço. */
const APPT_COLETIVO = "dddddddd-7777-4000-8000-000000004071";
const TIPO_COLETIVO = "dddddddd-7778-4000-8000-000000001071";
const OCORRENCIA_COLETIVA = "dddddddd-7779-4000-8000-000000001071";

function seedOrg(org: string, slug: string, modo: string, membros: ReadonlyArray<readonly [string, string]>): string {
  const pipeline = org.replace("-0000-", "-5555-");
  const etapa = org.replace("-0000-", "-5556-");
  return `
    insert into public.organizations (id, slug, legal_name, display_name, settings)
      values ('${org}', '${slug}', '${slug}', '${slug}', '{"visibility_mode":"${modo}"}'::jsonb)
      on conflict do nothing;
    ${membros
      .map(
        ([u, papel]) => `insert into public.user_organizations (user_id, organization_id, role, accepted_at)
           values ('${u}', '${org}', '${papel}', now()) on conflict do nothing;`,
      )
      .join("\n")}
    insert into public.crm_pipelines (id, organization_id, name, slug)
      values ('${pipeline}', '${org}', 'Funil ${slug}', '${slug}') on conflict do nothing;
    insert into public.crm_stages (id, organization_id, pipeline_id, name, slug, position)
      values ('${etapa}', '${org}', '${pipeline}', 'Novo', 'novo', 1000) on conflict do nothing;`;
}

function seedLead(lead: string, org: string, dono: string): string {
  const pipeline = org.replace("-0000-", "-5555-");
  const etapa = org.replace("-0000-", "-5556-");
  return `insert into public.crm_leads (id, organization_id, pipeline_id, stage_id, title, owner_user_id)
    values ('${lead}', '${org}', '${pipeline}', '${etapa}', 'Negócio 1071', '${dono}') on conflict do nothing;`;
}

beforeAll(() => {
  const usuarios = [AGENT_A, AGENT_B, GERENTE, AGENT_C, AGENT_D, ESTRANHO]
    .map(
      (u, i) =>
        `insert into auth.users (id, email) values ('${u}', 'inv-1071-${i}@invariant.test') on conflict do nothing;`,
    )
    .join("\n");
  sql(`
    ${usuarios}
    ${seedOrg(ORG_OWN, "inv-1071-own", "own", [
      [AGENT_A, "agent"],
      [AGENT_B, "agent"],
      [GERENTE, "manager"],
    ])}
    ${seedOrg(ORG_ALL, "inv-1071-all", "all", [
      [AGENT_C, "agent"],
      [AGENT_D, "agent"],
    ])}
    ${seedOrg(ORG_OUTRA, "inv-1071-outra", "all", [[ESTRANHO, "agent"]])}
    ${seedLead(LEAD_A, ORG_OWN, AGENT_A)}
    ${seedLead(LEAD_B, ORG_OWN, AGENT_B)}
    ${seedLead(LEAD_D, ORG_ALL, AGENT_D)}
    ${seedLead(LEAD_OUTRA, ORG_OUTRA, ESTRANHO)}
    -- Agenda dos colegas DESLIGADA na empresa own: a régua de compromisso é só o dono.
    update public.organizations
       set settings = settings || '{"colegas_podem_mexer_na_agenda": false}'::jsonb
     where id = '${ORG_OWN}';
    ${seedAppt(APPT_A, ORG_OWN, AGENT_A)}
    ${seedAppt(APPT_B, ORG_OWN, AGENT_B)}
    ${seedAppt(APPT_OUTRA, ORG_OUTRA, ESTRANHO)}
    insert into public.calendar_event_types (id, organization_id, name, slug, category, duration_minutes)
      values ('${TIPO_COLETIVO}', '${ORG_OWN}', 'Aula coletiva 1071', 'aula-coletiva-1071', 'consulta', 30)
      on conflict do nothing;
    insert into public.calendar_service_occurrences
      (id, organization_id, event_type_id, starts_at, ends_at, booking_mode)
      values ('${OCORRENCIA_COLETIVA}', '${ORG_OWN}', '${TIPO_COLETIVO}',
              date_trunc('hour', now()) + interval '3 days', date_trunc('hour', now()) + interval '3 days 30 minutes',
              'collective_limited')
      on conflict do nothing;
    -- O compromisso de serviço só nasce pelo escritor de serviço (contato, chave de operação,
    -- capacidade): o gatilho de guarda é desligado SÓ para semear o ESTADO que importa aqui —
    -- linha sem dono presa a uma ocorrência. A ocorrência existe, então a FK seria satisfeita.
    begin;
    set local session_replication_role = replica;
    insert into public.calendar_appointments
      (id, organization_id, title, starts_at, ends_at, owner_user_id, status, event_type_id, service_occurrence_id)
      values ('${APPT_COLETIVO}', '${ORG_OWN}', 'Aula coletiva 1071',
              date_trunc('hour', now()) + interval '3 days', date_trunc('hour', now()) + interval '3 days 30 minutes',
              null, 'confirmed', '${TIPO_COLETIVO}', '${OCORRENCIA_COLETIVA}')
      on conflict (id) do nothing;
    commit;
  `);
});

function seedAppt(appt: string, org: string, dono: string): string {
  return `insert into public.calendar_appointments
      (id, organization_id, title, starts_at, ends_at, owner_user_id, status)
    values ('${appt}', '${org}', 'Compromisso 1071', now() + interval '2 days',
            now() + interval '2 days 30 minutes', '${dono}', 'confirmed')
    on conflict (id) do nothing;`;
}

function comoLogin(usuario: string, chamada: string): string {
  return sql(`
    begin;
    set local role authenticated;
    select set_config('request.jwt.claims', '{"sub":"${usuario}"}', true) is not null;
    ${chamada}
    rollback;`);
}

function erroDe(fn: () => unknown): string | null {
  try {
    fn();
    return null;
  } catch (err) {
    return motivoDoErro(err);
  }
}

/**
 * As linhas `ERROR:`/`HINT:` do psql, sem o prefixo de posição: o que quem chama
 * recebe de volta. Dois pedidos que só diferem no id têm de devolver o MESMO.
 */
function respostaDoBanco(erro: string | null): string {
  return (erro ?? "")
    .split("\n")
    .map((l) => l.replace(/^.*?(ERROR|HINT|DETAIL):/u, "$1:"))
    .filter((l) => /^(ERROR|HINT|DETAIL):/u.test(l))
    .join("\n");
}

function lote(evento: string, ids: string[], org = ORG_OWN): string {
  return `select 'EMITIU:' || public.emit_event('${evento}', 'crm_lead', null,
     '{"action":"x","lead_ids":${JSON.stringify(ids)}}'::jsonb, '{}'::jsonb, '${org}'::uuid);`;
}

function idsInexistentes(n: number): string[] {
  return Array.from({ length: n }, (_, i) => `dddddddd-8888-4000-8000-${String(i).padStart(12, "0")}`);
}

function compromisso(evento: string, kind: string, appt: string | null, payload = "{}"): string {
  return `select 'EMITIU:' || public.emit_event('${evento}', '${kind}', ${appt ? `'${appt}'::uuid` : "null"},
     '${payload}'::jsonb, '{}'::jsonb, '${ORG_OWN}'::uuid);`;
}

function mudouEtapa(lead: string, org: string): string {
  return `select 'EMITIU:' || public.emit_event('lead.stage_changed', 'crm_lead', '${lead}'::uuid,
    '{}'::jsonb, '{}'::jsonb, '${org}'::uuid);`;
}

describe("1071 — empresa em modo own: o agent só emite para negócio que enxerga", () => {
  it("agent A emite lead.stage_changed para o negócio de B — 42501", () => {
    const erro = erroDe(() => comoLogin(AGENT_A, mudouEtapa(LEAD_B, ORG_OWN)));
    expect(erro, "agent emitiu evento para negócio que não enxerga").not.toBeNull();
    expect(erro).toContain("lead_event_not_visible");
  });

  it("CONTROLE: agent A emite para o próprio negócio", () => {
    expect(comoLogin(AGENT_A, mudouEtapa(LEAD_A, ORG_OWN))).toContain("EMITIU:");
  });

  it("CONTROLE: o gerente emite para qualquer negócio da empresa", () => {
    expect(comoLogin(GERENTE, mudouEtapa(LEAD_B, ORG_OWN))).toContain("EMITIU:");
    expect(comoLogin(GERENTE, mudouEtapa(LEAD_A, ORG_OWN))).toContain("EMITIU:");
  });

  it("negócio de OUTRA empresa, dentro da própria organização — 42501", () => {
    const erro = erroDe(() => comoLogin(GERENTE, mudouEtapa(LEAD_OUTRA, ORG_OWN)));
    expect(erro, "emitiu evento para negócio de outra empresa").not.toBeNull();
    expect(erro).toContain("lead_event_not_visible");
  });

  it("negócio de OUTRA empresa, apontando a organização dela — recusado", () => {
    const erro = erroDe(() => comoLogin(AGENT_A, mudouEtapa(LEAD_OUTRA, ORG_OUTRA)));
    expect(erro, "emitiu evento na organização de outra empresa").not.toBeNull();
  });

  it("pelo fn_log_event (payload.lead_id do negócio de B) — 42501; o próprio passa", () => {
    const erro = erroDe(() =>
      comoLogin(
        AGENT_A,
        `select public.fn_log_event('${ORG_OWN}'::uuid, 'lead.stage_changed', '{"lead_id":"${LEAD_B}"}'::jsonb);`,
      ),
    );
    expect(erro, "fn_log_event emitiu para negócio que não enxerga").not.toBeNull();
    expect(erro).toContain("lead_event_not_visible");
    expect(
      comoLogin(
        AGENT_A,
        `select 'EMITIU:' || public.fn_log_event('${ORG_OWN}'::uuid, 'lead.stage_changed', '{"lead_id":"${LEAD_A}"}'::jsonb);`,
      ),
    ).toContain("EMITIU:");
  });

  it("entity_id visível com payload.lead_id do negócio de B — 42501", () => {
    const erro = erroDe(() =>
      comoLogin(
        AGENT_A,
        `select public.emit_event('lead.tag_added', 'crm_lead', '${LEAD_A}'::uuid,
           '{"lead_id":"${LEAD_B}"}'::jsonb, '{}'::jsonb, '${ORG_OWN}'::uuid);`,
      ),
    );
    expect(erro).toContain("lead_event_not_visible");
  });

  it("lead.* sem negócio identificável — 42501", () => {
    const erro = erroDe(() =>
      comoLogin(
        AGENT_A,
        `select public.emit_event('lead.created', 'crm_lead', null, '{}'::jsonb, '{}'::jsonb, '${ORG_OWN}'::uuid);`,
      ),
    );
    expect(erro).toContain("lead_event_not_visible");
  });

  it("evento agregado do lote: lead_ids visíveis passam; com o negócio de B — 42501", () => {
    const lote = (ids: string[]) =>
      `select 'EMITIU:' || public.emit_event('lead.bulk_moved', 'crm_lead', null,
         '{"action":"move","lead_ids":${JSON.stringify(ids)}}'::jsonb, '{}'::jsonb, '${ORG_OWN}'::uuid);`;
    expect(comoLogin(AGENT_A, lote([LEAD_A]))).toContain("EMITIU:");
    const erro = erroDe(() => comoLogin(AGENT_A, lote([LEAD_A, LEAD_B])));
    expect(erro, "lote emitiu com negócio que não enxerga").not.toBeNull();
    expect(erro).toContain("lead_event_not_visible");
  });

  it("CONTROLE: o service_role (sem sessão) emite para qualquer negócio", () => {
    const saida = sql(`
      begin;
      set local role service_role;
      ${mudouEtapa(LEAD_B, ORG_OWN)}
      rollback;`);
    expect(saida).toContain("EMITIU:");
  });

  it("CONTROLE: o gatilho de crm_leads não é calado (na sessão de A, o negócio de A passa para B)", () => {
    // Dono do banco com as claims de A (sem `set role`, para a RLS não barrar o UPDATE antes):
    // `auth.uid()` = A dentro do gatilho, e depois do UPDATE A já não enxerga o negócio. Sem a
    // isenção de `pg_trigger_depth() > 0`, o `lead.assigned` do gatilho seria recusado e o
    // UPDATE inteiro cairia.
    const saida = sql(`
      begin;
      select set_config('request.jwt.claims', '{"sub":"${AGENT_A}"}', true) is not null;
      update public.crm_leads set owner_user_id = '${AGENT_B}' where id = '${LEAD_A}';
      select 'EVENTOS:' || count(*) from public.event_log
       where organization_id = '${ORG_OWN}' and event_type = 'lead.assigned' and entity_id = '${LEAD_A}';
      rollback;`);
    expect(saida).toMatch(/EVENTOS:[1-9]/u);
  });
});

describe("1071 — empresa de visão ampla: o agent emite como antes", () => {
  it("agent C emite lead.stage_changed para o negócio de D", () => {
    expect(comoLogin(AGENT_C, mudouEtapa(LEAD_D, ORG_ALL))).toContain("EMITIU:");
  });
});

describe("1071 — o kind não tira o entity_id da conferência", () => {
  it("lead.stage_changed com kind 'deal' e o negócio de B no entity_id (lead_ids vazio) — 42501", () => {
    const erro = erroDe(() =>
      comoLogin(
        AGENT_A,
        `select public.emit_event('lead.stage_changed', 'deal', '${LEAD_B}'::uuid,
           '{"lead_ids":[]}'::jsonb, '{}'::jsonb, '${ORG_OWN}'::uuid);`,
      ),
    );
    expect(erro, "trocar o kind fez o entity_id escapar da conferência").not.toBeNull();
    expect(erro).toContain("lead_event_not_visible");
  });

  it("lead.* com entity_id que não é negócio (kind qualquer) — 42501", () => {
    const erro = erroDe(() =>
      comoLogin(
        AGENT_A,
        `select public.emit_event('lead.updated', 'organization', '${ORG_OWN}'::uuid,
           '{}'::jsonb, '{}'::jsonb, '${ORG_OWN}'::uuid);`,
      ),
    );
    expect(erro).toContain("lead_event_not_visible");
  });

  it("lead_ids vazio não identifica negócio — 42501", () => {
    const erro = erroDe(() => comoLogin(AGENT_A, lote("lead.bulk_moved", [])));
    expect(erro, "lote vazio passou como negócio identificado").not.toBeNull();
    expect(erro).toContain("lead_event_not_visible");
  });
});

describe("1071 — lead_ids não responde se um UUID existe noutra empresa", () => {
  it("id inexistente e id de outra empresa recusam com a MESMA resposta (lote e entity_id)", () => {
    const inexistente = erroDe(() => comoLogin(GERENTE, lote("lead.bulk_moved", [LEAD_A, LEAD_INEXISTENTE])));
    const deOutra = erroDe(() => comoLogin(GERENTE, lote("lead.bulk_moved", [LEAD_A, LEAD_OUTRA])));
    expect(inexistente, "id inexistente passou no lote").not.toBeNull();
    expect(deOutra).not.toBeNull();
    expect(respostaDoBanco(inexistente)).toContain("lead_event_not_visible");
    expect(respostaDoBanco(inexistente)).toBe(respostaDoBanco(deOutra));

    const porEntidade = (lead: string) =>
      respostaDoBanco(erroDe(() => comoLogin(GERENTE, mudouEtapa(lead, ORG_OWN))));
    expect(porEntidade(LEAD_INEXISTENTE)).toContain("lead_event_not_visible");
    expect(porEntidade(LEAD_INEXISTENTE)).toBe(porEntidade(LEAD_OUTRA));
  });

  it("CONTROLE: lead.bulk_deleted ignora id inexistente e de outra empresa (o lote já apagou)", () => {
    expect(
      comoLogin(AGENT_A, lote("lead.bulk_deleted", [LEAD_A, LEAD_INEXISTENTE, LEAD_OUTRA])),
    ).toContain("EMITIU:");
  });

  it("lead.bulk_deleted com negócio desta empresa que a pessoa não vê — 42501", () => {
    const erro = erroDe(() => comoLogin(AGENT_A, lote("lead.bulk_deleted", [LEAD_INEXISTENTE, LEAD_B])));
    expect(erro).toContain("lead_event_not_visible");
  });
});

describe("1071 — lead_ids tem o teto do lote do app (50)", () => {
  it("CONTROLE: 50 ids passam; 51 recusam", () => {
    expect(comoLogin(AGENT_A, lote("lead.bulk_deleted", idsInexistentes(50)))).toContain("EMITIU:");
    const erro = erroDe(() => comoLogin(AGENT_A, lote("lead.bulk_deleted", idsInexistentes(51))));
    expect(erro, "lote acima do teto passou").not.toBeNull();
    expect(erro).toContain("lead_event_batch_too_large");
  });

  it("CONTROLE: o gerente emite o lote com negócios de colegas", () => {
    expect(comoLogin(GERENTE, lote("lead.bulk_moved", [LEAD_A, LEAD_B]))).toContain("EMITIU:");
  });
});

describe("1071 — compromisso: a régua da calendar_appointments_select", () => {
  it("agenda dos colegas desligada: A emite appointment.created para o compromisso de B — 42501", () => {
    const erro = erroDe(() =>
      comoLogin(AGENT_A, compromisso("appointment.created", "calendar_appointment", APPT_B)),
    );
    expect(erro, "emitiu evento para compromisso que não enxerga").not.toBeNull();
    expect(erro).toContain("appointment_event_not_visible");
  });

  it("CONTROLE: A emite para o próprio compromisso (o que a Agenda faz depois de gravar)", () => {
    expect(
      comoLogin(AGENT_A, compromisso("appointment.created", "calendar_appointment", APPT_A)),
    ).toContain("EMITIU:");
  });

  it("kind trocado, payload.appointment_id de B, compromisso de outra empresa e sem compromisso — 42501", () => {
    for (const chamada of [
      compromisso("appointment.cancelled", "outra_coisa", APPT_B),
      compromisso("appointment.rescheduled", "calendar_appointment", APPT_A, `{"appointment_id":"${APPT_B}"}`),
      compromisso("appointment.confirmed", "calendar_appointment", APPT_OUTRA),
      compromisso("appointment.created", "calendar_appointment", null),
    ]) {
      const erro = erroDe(() => comoLogin(AGENT_A, chamada));
      expect(erro, chamada).not.toBeNull();
      expect(erro).toContain("appointment_event_not_visible");
    }
  });

  it("CONTROLE: serviço coletivo sem profissional, agenda dos colegas desligada: A emite appointment.rescheduled", () => {
    // A Agenda libera qualquer membro a mexer nele (`exigeDonoDoCompromisso`) e emite pela
    // sessão depois de gravar: recusar aqui perdia o evento de uma mudança legítima.
    expect(
      comoLogin(AGENT_A, compromisso("appointment.rescheduled", "calendar_appointment", APPT_COLETIVO)),
    ).toContain("EMITIU:");
  });

  it("CONTROLE: na mesma empresa, o compromisso de B com profissional continua recusado", () => {
    const erro = erroDe(() =>
      comoLogin(AGENT_A, compromisso("appointment.rescheduled", "calendar_appointment", APPT_B)),
    );
    expect(erro, "o ramo do serviço coletivo abriu o compromisso de um colega").not.toBeNull();
    expect(erro).toContain("appointment_event_not_visible");
  });

  it("CONTROLE: com a agenda dos colegas LIGADA, A emite para o compromisso de B", () => {
    const saida = sql(`
      begin;
      update public.organizations
         set settings = settings || '{"colegas_podem_mexer_na_agenda": true}'::jsonb
       where id = '${ORG_OWN}';
      set local role authenticated;
      select set_config('request.jwt.claims', '{"sub":"${AGENT_A}"}', true) is not null;
      ${compromisso("appointment.created", "calendar_appointment", APPT_B)}
      rollback;`);
    expect(saida).toContain("EMITIU:");
  });

  it("CONTROLE: o gerente e o service_role emitem para o compromisso de B", () => {
    expect(
      comoLogin(GERENTE, compromisso("appointment.created", "calendar_appointment", APPT_B)),
    ).toContain("EMITIU:");
    const saida = sql(`
      begin;
      set local role service_role;
      ${compromisso("appointment.created", "calendar_appointment", APPT_B)}
      rollback;`);
    expect(saida).toContain("EMITIU:");
  });
});

describe("1071 — conversão de anúncio é reservada ao servidor", () => {
  it("ad_conversion.retry_requested por login (negócio de B ou próprio) — recusado", () => {
    for (const [evento, lead] of [
      ["ad_conversion.retry_requested", LEAD_B],
      ["ad_conversion.retry_requested", LEAD_A],
      ["ad_conversion.click_retry_requested", LEAD_B],
    ] as const) {
      const erro = erroDe(() =>
        comoLogin(
          AGENT_A,
          `select public.emit_event('${evento}', 'crm_lead', '${lead}'::uuid,
             '{}'::jsonb, '{}'::jsonb, '${ORG_OWN}'::uuid);`,
        ),
      );
      expect(erro, `${evento} por login para ${lead}`).not.toBeNull();
      expect(erro).toContain("reserved_message_received");
    }
  });

  it("CONTROLE: o service_role pede o reenvio", () => {
    const saida = sql(`
      begin;
      set local role service_role;
      select 'EMITIU:' || public.emit_event('ad_conversion.retry_requested', 'crm_lead', '${LEAD_B}'::uuid,
        '{}'::jsonb, '{}'::jsonb, '${ORG_OWN}'::uuid);
      rollback;`);
    expect(saida).toContain("EMITIU:");
  });
});
