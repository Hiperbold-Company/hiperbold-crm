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
  `);
});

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
