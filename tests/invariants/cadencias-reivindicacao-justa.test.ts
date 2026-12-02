/**
 * Cadências (migration 1063, fork Hiperbold): a rodada do worker é dividida entre empresas.
 *
 * O oficial pega as 50 inscrições vencidas mais antigas da instalação inteira: uma empresa
 * com fila grande ocupava a rodada e as outras esperavam. Aqui `fn_cadencias_reivindicar`
 * pega no máximo 10 por organização por rodada, em rodízio, até 50.
 *
 * Fixture: empresa A com 15 inscrições vencidas (mais antigas), empresa B com 2.
 * Controle: sem a cota, a rodada traria só as de A (são as mais antigas e cabem no lote).
 */
import { beforeAll, describe, expect, it } from "vitest";

import { sql } from "./gov-helpers";

const ORG_A = "ca1063f0-0000-4000-8000-00000000000a";
const ORG_B = "ca1063f0-0000-4000-8000-00000000000b";

function semear(org: string, sufixo: string, quantas: number, idadeMin: number): string {
  const pipeline = `ca1063f0-1111-4000-8000-0000000000${sufixo}1`;
  const stage = `ca1063f0-1111-4000-8000-0000000000${sufixo}2`;
  const contato = `ca1063f0-1111-4000-8000-0000000000${sufixo}3`;
  const cadencia = `ca1063f0-1111-4000-8000-0000000000${sufixo}4`;
  return `
    insert into public.organizations (id, slug, legal_name, display_name, settings)
      values ('${org}', 'cad-justa-${sufixo}', 'Empresa ${sufixo}', 'Empresa ${sufixo}', '{"cadencias":{"enabled":true}}'::jsonb);
    insert into public.crm_pipelines (id, organization_id, name, slug) values ('${pipeline}', '${org}', 'Funil', 'funil-${sufixo}');
    insert into public.crm_stages (id, organization_id, pipeline_id, name, slug, position)
      values ('${stage}', '${org}', '${pipeline}', 'Novo', 'novo', 1000);
    insert into public.contacts (id, organization_id, display_name, email)
      values ('${contato}', '${org}', 'Pessoa ${sufixo}', 'pessoa-${sufixo}@synthetic.test');
    insert into public.email_cadences (id, organization_id, name, status) values ('${cadencia}', '${org}', 'Sequência', 'ativa');
    with leads as (
      insert into public.crm_leads (organization_id, pipeline_id, stage_id, title, contact_id)
        select '${org}', '${pipeline}', '${stage}', 'Lead ' || g, '${contato}' from generate_series(1, ${quantas}) g
        returning id
    )
    insert into public.email_cadence_enrollments (organization_id, cadence_id, lead_id, contact_id, proximo_em)
      select '${org}', '${cadencia}', id, '${contato}', now() - interval '${idadeMin} minutes' from leads;`;
}

beforeAll(() => {
  sql(`select public.fn_cadencias_provisionar();
    insert into public.modulos_instalados(modulo,estado) values('cadencias','ativo') on conflict(modulo) do update set estado='ativo';
    ${semear(ORG_A, "a", 15, 120)}
    ${semear(ORG_B, "b", 2, 10)}`);
});

describe("fn_cadencias_reivindicar divide a rodada entre empresas", () => {
  it("controle: a fixture tem 17 vencidas, e as 15 de A são as mais antigas", () => {
    expect(sql(`select count(*) from public.email_cadence_enrollments where status='ativa' and proximo_em<=now()`)).toBe("17");
  });

  it("a rodada traz no máximo 10 de A e as 2 de B; a segunda rodada traz as 5 que faltam de A", () => {
    const porOrg = (lote: string) =>
      sql(`select coalesce(string_agg(org || '=' || n, ',' order by org), '') from (
             select x->>'organization_id' as org, count(*) as n from jsonb_array_elements('${lote}'::jsonb) x group by 1) t`);
    const primeira = sql(`select public.fn_cadencias_reivindicar(now())::text`);
    expect(porOrg(primeira)).toBe(`${ORG_A}=10,${ORG_B}=2`);
    const segunda = sql(`select public.fn_cadencias_reivindicar(now())::text`);
    expect(porOrg(segunda)).toBe(`${ORG_A}=5`);
    expect(sql(`select public.fn_cadencias_reivindicar(now())::text`)).toBe("[]");
  });
});
