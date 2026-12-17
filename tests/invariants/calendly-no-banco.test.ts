/**
 * Módulo Calendly no banco (migration 1261 + apêndice do baseline):
 *   - `calendar_appointments.source` aceita 'calendly' e a coluna `external_ref` existe;
 *   - o índice único `(organization_id, source, external_ref)` é o dedupe do webhook;
 *   - a view de candidatos ao Google NÃO lista reunião do Calendly (senão o cron
 *     criaria um segundo evento na agenda de quem atende);
 *   - a reunião do Calendly não é recusada por sobreposição (o horário foi
 *     decidido lá), e as outras marcações continuam a enxergá-la como ocupada;
 *   - `tenant_integrations` aceita provider 'calendly'.
 */
import { execFileSync } from "node:child_process";

import { beforeAll, describe, expect, it } from "vitest";

const container = process.env.TEST_DB_CONTAINER;
if (!container) throw new Error("TEST_DB_CONTAINER not set — rode via `pnpm test:db`");
const containerName: string = container;

function sql(script: string): string {
  return execFileSync(
    "docker",
    ["exec", "-i", containerName, "psql", "-U", "postgres", "-d", "postgres", "-v", "ON_ERROR_STOP=1", "-tA", "-f", "-"],
    { input: script, encoding: "utf8" },
  ).trim();
}

function falha(script: string): string {
  try {
    sql(script);
  } catch (e) {
    return String((e as { stderr?: string }).stderr ?? e);
  }
  throw new Error("esperava erro do banco");
}

const ORG = "ca1e0000-0000-4000-8000-00000000000a";
const DONO = "ca1e0000-1111-4000-8000-000000000001";
const CONTATO = "ca1e0000-2222-4000-8000-000000000001";
const REF = "https://api.calendly.com/scheduled_events/E/invitees/I";

beforeAll(() => {
  sql(`
    insert into auth.users (id, email) values ('${DONO}', 'calendly@invariant.test') on conflict (id) do nothing;
    insert into public.organizations (id, slug, legal_name, display_name)
      values ('${ORG}', 'calendly-inv', 'Calendly Inv', 'Calendly Inv') on conflict (id) do nothing;
    insert into public.contacts (id, organization_id, name) values ('${CONTATO}', '${ORG}', 'Cliente') on conflict (id) do nothing;
    delete from public.calendar_appointments where organization_id = '${ORG}';
  `);
});

const insere = (ref: string | null, source: string, inicio: string, fim: string) => `
  insert into public.calendar_appointments
    (organization_id, contact_id, owner_user_id, title, starts_at, ends_at, status, source, external_ref, created_by_kind)
  values ('${ORG}', '${CONTATO}', '${DONO}', 'Reunião', '${inicio}', '${fim}', 'confirmed', '${source}',
          ${ref === null ? "null" : `'${ref}'`}, 'contact')
  returning id;`;

describe("Calendly no banco", () => {
  it("aceita source 'calendly' com external_ref, e o mesmo external_ref de novo bate no índice único", () => {
    expect(sql(insere(REF, "calendly", "2027-02-01 14:00+00", "2027-02-01 14:30+00"))).toMatch(/[0-9a-f-]{36}/);
    expect(falha(insere(REF, "calendly", "2027-02-02 14:00+00", "2027-02-02 14:30+00"))).toContain(
      "calendar_appointments_external_ref_uniq",
    );
  });

  it("a reunião do Calendly entra por cima de outra do mesmo dono; a marcação comum continua recusada", () => {
    sql(insere(null, "ui", "2027-03-01 10:00+00", "2027-03-01 11:00+00"));
    expect(sql(insere(`${REF}-2`, "calendly", "2027-03-01 10:30+00", "2027-03-01 11:30+00"))).toMatch(/[0-9a-f-]{36}/);
    expect(falha(insere(null, "ui", "2027-03-01 10:45+00", "2027-03-01 11:15+00"))).toContain("Horário indisponível");
  });

  it("a view de candidatos ao Google não lista reunião do Calendly", () => {
    const n = sql(`
      select count(*) from public.calendar_service_google_candidates v
        join public.calendar_appointments a on a.id = v.id
       where a.organization_id = '${ORG}' and a.source = 'calendly';`);
    expect(n).toBe("0");
    const comuns = sql(`
      select count(*) from public.calendar_service_google_candidates v
        join public.calendar_appointments a on a.id = v.id
       where a.organization_id = '${ORG}' and a.source = 'ui';`);
    expect(Number(comuns)).toBeGreaterThan(0);
  });

  it("tenant_integrations aceita provider 'calendly' e recusa provedor inventado", () => {
    expect(
      sql(`insert into public.tenant_integrations (organization_id, provider, oauth_access_token_encrypted, webhook_secret_encrypted)
           values ('${ORG}', 'calendly', '\\x', '\\x')
           on conflict (organization_id, provider) do update set status = excluded.status returning provider;`).split("\n")[0],
    ).toBe("calendly");
    expect(
      falha(`insert into public.tenant_integrations (organization_id, provider, oauth_access_token_encrypted, webhook_secret_encrypted)
             values ('${ORG}', 'inventado', '\\x', '\\x');`),
    ).toContain("tenant_integrations_provider_check");
  });
});
