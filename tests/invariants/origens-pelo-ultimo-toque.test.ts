import { beforeAll, describe, expect, it } from "vitest";

import { sql } from "./gov-helpers";

/**
 * A aba Origens conta pelo ÚLTIMO toque (migration 1262), no banco do baseline e sob a role
 * `authenticated` com o JWT do gerente — a função é SECURITY INVOKER.
 *
 *   - L1: primeiro toque google (custom_fields), último toque instagram  → conta em instagram;
 *   - L2: primeiro toque facebook, último toque só com gclid (sem UTM)   → continua facebook;
 *   - L3: nunca recadastrado, google                                     → google.
 *
 * E a escrita do último toque no negócio com a prova de nascimento da Meta: o gatilho
 * `trg_guard_meta_capi_lead_birth_v1` aceita mudar o `source_metadata` quando a chave reservada
 * fica igual (é o que o recadastro faz) e segue recusando mudá-la (controle).
 *
 * Namespace d1262…, exclusivo deste arquivo. Sem PII.
 */

const ORG = "d1262000-0000-4000-8000-000000000001";
const M = "d1262000-1111-4000-8000-000000000001";
const P1 = "d1262000-5555-4000-8000-000000000001";
const S1 = "d1262000-6666-4000-8000-000000000001";
const C1 = "d1262000-3333-4000-8000-000000000001";
const L1 = "d1262000-7777-4000-8000-000000000001";
const L2 = "d1262000-7777-4000-8000-000000000002";
const L3 = "d1262000-7777-4000-8000-000000000003";
const L4 = "d1262000-7777-4000-8000-000000000004";

const FROM = "2026-12-01T00:00:00+00";
const TO = "2026-12-31T00:00:00+00";

beforeAll(() => {
  sql(`
    set session_replication_role = replica;
    insert into auth.users (id, email) values ('${M}', 'ut-m@invariant.test') on conflict do nothing;
    insert into public.organizations (id, slug, legal_name, display_name, timezone)
      values ('${ORG}', 'ut-org', 'UT Org', 'UT Org', 'America/Sao_Paulo') on conflict do nothing;
    insert into public.user_organizations (user_id, organization_id, role, accepted_at)
      values ('${M}', '${ORG}', 'manager', now()) on conflict do nothing;
    insert into public.crm_pipelines (id, organization_id, name, slug, position)
      values ('${P1}', '${ORG}', 'Vendas', 'vendas', 1000) on conflict do nothing;
    insert into public.crm_stages (id, organization_id, pipeline_id, name, slug, position)
      values ('${S1}', '${ORG}', '${P1}', 'Novo', 'novo', 1000) on conflict do nothing;
    insert into public.contacts (id, organization_id, display_name)
      values ('${C1}', '${ORG}', 'UT Contato') on conflict do nothing;
    insert into public.crm_leads (id, organization_id, pipeline_id, stage_id, contact_id, title, status, owner_user_id, currency, created_at, custom_fields, source_metadata) values
      ('${L1}', '${ORG}', '${P1}', '${S1}', '${C1}', 'L1', 'open', '${M}', 'BRL', '2026-12-10T15:00:00Z',
        '{"utm_source":"google"}', '{"ultimo_toque":{"utm_source":"Instagram","registrado_em":"2026-12-15T10:00:00Z"}}'),
      ('${L2}', '${ORG}', '${P1}', '${S1}', '${C1}', 'L2', 'open', '${M}', 'BRL', '2026-12-10T15:00:00Z',
        '{"utm_source":"facebook"}', '{"ultimo_toque":{"gclid":"G-1"}}'),
      ('${L3}', '${ORG}', '${P1}', '${S1}', '${C1}', 'L3', 'open', '${M}', 'BRL', '2026-12-10T15:00:00Z',
        '{"utm_source":"google"}', '{}'),
      ('${L4}', '${ORG}', '${P1}', '${S1}', '${C1}', 'L4', 'open', '${M}', 'BRL', '2026-11-01T15:00:00Z',
        '{}', '{"meta_capi_lead_birth_v1":{"ctwa_clid":"C-1","message_id":"m-1"}}')
    on conflict do nothing;
    set session_replication_role = origin;
  `);
});

function origens(): Record<string, unknown> {
  const out = sql(`
    set role authenticated;
    do $c$ begin perform set_config('request.jwt.claims', '{"sub":"${M}"}', false); end $c$;
    select 'J:' || public.fn_desempenho_origens('${ORG}', '${FROM}', '${TO}', null, null)::text;
  `);
  const linha = out.split("\n").find((l) => l.startsWith("J:"));
  if (!linha) throw new Error(`saída inesperada: ${out}`);
  return JSON.parse(linha.slice(2)) as Record<string, unknown>;
}

describe("fn_desempenho_origens pelo último toque", () => {
  it("o último toque com UTM decide a origem; sem UTM nele, vale o primeiro", () => {
    const j = origens();
    expect(j.total).toBe(3);
    const porSource = (j.por_source as Array<Record<string, unknown>>).map((o) => [o.chave, o.total]);
    // Empate em total e ganhos: a ordem é a da chave.
    expect(porSource).toEqual([
      ["facebook", 1],
      ["google", 1],
      ["instagram", 1],
    ]);
  });
});

describe("o último toque no negócio com a prova de nascimento da Meta", () => {
  it("gravar ultimo_toque mantendo a chave reservada passa pelo gatilho; mudá-la segue recusado", () => {
    sql(`
      set role service_role;
      update public.crm_leads
         set source_metadata = source_metadata || '{"ultimo_toque":{"utm_source":"ig"}}'::jsonb
       where id = '${L4}' and organization_id = '${ORG}';
    `);
    const lido = sql(`select source_metadata::text from public.crm_leads where id = '${L4}';`);
    expect(JSON.parse(lido.trim())).toEqual({
      meta_capi_lead_birth_v1: { ctwa_clid: "C-1", message_id: "m-1" },
      ultimo_toque: { utm_source: "ig" },
    });
    expect(() =>
      sql(`
        set role service_role;
        update public.crm_leads
           set source_metadata = source_metadata || '{"meta_capi_lead_birth_v1":{"ctwa_clid":"OUTRO"}}'::jsonb
         where id = '${L4}';
      `),
    ).toThrow(/meta_capi_lead_birth_v1_reserved/);
  });
});
