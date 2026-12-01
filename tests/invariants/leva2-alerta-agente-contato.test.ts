/**
 * Migration 1031: `agent_inbox_items` ganha `agent_id` e `contact_id` (Central de alertas, novo visual).
 *
 * Provado no Postgres real: as colunas existem, as FKs são `on delete set null`, o trigger deriva o contato
 * da conversa no INSERT, o que o emissor informa vence a derivação, e o backfill (a própria migration,
 * reaplicada) preenche o contato de alertas antigos de conversa.
 *
 * Roda via `pnpm test:db tests/invariants/leva2-alerta-agente-contato.test.ts`.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { beforeAll, describe, expect, it } from "vitest";

import { sql } from "./psql-transporte";

const ORG = "10310000-0000-4000-8000-00000000000a";
const OUTRA = "10310000-0000-4000-8000-00000000000b";
const CONTATO = "10310000-0000-4000-8000-000000000001";
const CONTATO_OUTRA_ORG = "10310000-0000-4000-8000-000000000002";
const SESSAO = "10310000-0000-4000-8000-000000000003";
const CONVERSA = "10310000-0000-4000-8000-000000000004";
const AGENTE = "10310000-0000-4000-8000-000000000005";
const AGENTE_INFORMADO = "10310000-0000-4000-8000-000000000006";

const AGENTE_OUTRA_ORG = "10310000-0000-4000-8000-000000000007";

const MIGRATION = readFileSync(
  join(process.cwd(), "supabase/migrations/20261201120300_1031_alerta_agente_e_contato.sql"),
  "utf8",
);

function criarAlerta(extra: { refKind: string; refId: string; agentId?: string; contactId?: string }): string {
  return sql(`
    insert into public.agent_inbox_items (organization_id, kind, title, ref_kind, ref_id, agent_id, contact_id)
      values ('${ORG}', 'other', 'alerta 1031', '${extra.refKind}', '${extra.refId}', ${extra.agentId ? `'${extra.agentId}'` : "null"}, ${extra.contactId ? `'${extra.contactId}'` : "null"})
      returning id;
  `)
    .split("\n")[0]!
    .trim();
}

function alvo(id: string): string {
  return sql(
    `select coalesce(contact_id::text,'-') || '|' || coalesce(agent_id::text,'-') from public.agent_inbox_items where id='${id}';`,
  );
}

beforeAll(() => {
  sql(`
    insert into public.organizations (id, slug, legal_name, display_name) values
      ('${ORG}', 'alerta-1031', 'Alerta 1031', 'Alerta 1031'),
      ('${OUTRA}', 'alerta-1031-b', 'Alerta 1031 B', 'Alerta 1031 B') on conflict do nothing;
    insert into public.contacts (id, organization_id, display_name) values
      ('${CONTATO}', '${ORG}', 'Cliente 1031'),
      ('${CONTATO_OUTRA_ORG}', '${OUTRA}', 'Cliente de outra org') on conflict do nothing;
    insert into public.channel_sessions (id, organization_id, waha_session_name, webhook_secret_encrypted)
      values ('${SESSAO}', '${ORG}', 'alerta-1031', '\\x00'::bytea) on conflict do nothing;
    insert into public.ai_agents (id, organization_id, name, system_prompt) values
      ('${AGENTE}', '${ORG}', 'Agente 1031', 'x'),
      ('${AGENTE_INFORMADO}', '${ORG}', 'Agente informado', 'x'),
      ('${AGENTE_OUTRA_ORG}', '${OUTRA}', 'Agente de outra org', 'x') on conflict do nothing;
    insert into public.conversations (id, organization_id, contact_id, channel_session_id, status, active_ai_agent_id)
      values ('${CONVERSA}', '${ORG}', '${CONTATO}', '${SESSAO}', 'open', '${AGENTE}') on conflict do nothing;
  `);
});

describe("1031: agent_inbox_items.agent_id e contact_id", () => {
  it("as colunas existem, são nulas e as FKs apagam para null", () => {
    const cols = sql(`
      select string_agg(column_name || ':' || is_nullable, ',' order by column_name)
        from information_schema.columns
       where table_schema='public' and table_name='agent_inbox_items' and column_name in ('agent_id','contact_id');
    `);
    expect(cols).toBe("agent_id:YES,contact_id:YES");
    const fks = sql(`
      select string_agg(a.attname || ':' || c.confrelid::regclass::text || ':' || c.confdeltype::text, ',' order by a.attname)
        from pg_constraint c
        join pg_attribute a on a.attrelid = c.conrelid and a.attnum = any (c.conkey)
       where c.conrelid = 'public.agent_inbox_items'::regclass and c.contype = 'f'
         and a.attname in ('agent_id','contact_id');
    `);
    expect(fks).toBe("agent_id:ai_agents:n,contact_id:contacts:n");
  });

  it("alerta de conversa nasce com o contato e o agente da conversa", () => {
    const id = criarAlerta({ refKind: "conversation", refId: CONVERSA });
    expect(alvo(id)).toBe(`${CONTATO}|${AGENTE}`);
  });

  it("o agente informado pelo emissor vence a derivação", () => {
    const id = criarAlerta({ refKind: "conversation", refId: CONVERSA, agentId: AGENTE_INFORMADO });
    expect(alvo(id)).toBe(`${CONTATO}|${AGENTE_INFORMADO}`);
  });

  it("agent_id e contact_id informados de OUTRA organização são descartados e a derivação segue", () => {
    const id = criarAlerta({
      refKind: "conversation",
      refId: CONVERSA,
      agentId: AGENTE_OUTRA_ORG,
      contactId: CONTATO_OUTRA_ORG,
    });
    expect(alvo(id)).toBe(`${CONTATO}|${AGENTE}`);
    const semRef = criarAlerta({ refKind: "other", refId: CONVERSA, agentId: AGENTE_OUTRA_ORG, contactId: CONTATO_OUTRA_ORG });
    expect(alvo(semRef)).toBe("-|-");
  });

  it("ref de outra organização não deriva nada (isolamento)", () => {
    const id = criarAlerta({ refKind: "contact", refId: CONTATO_OUTRA_ORG });
    expect(alvo(id)).toBe("-|-");
  });

  it("alerta sem ref_kind derivável fica nulo", () => {
    const id = sql(`
      insert into public.agent_inbox_items (organization_id, kind, title) values ('${ORG}', 'other', 'sem alvo') returning id;
    `)
      .split("\n")[0]!
      .trim();
    expect(alvo(id)).toBe("-|-");
  });

  it("backfill: reaplicar a migration preenche o contato de alertas antigos de conversa", () => {
    const id = criarAlerta({ refKind: "conversation", refId: CONVERSA });
    sql(`update public.agent_inbox_items set contact_id = null, agent_id = null where id = '${id}';`);
    expect(alvo(id)).toBe("-|-");
    sql(MIGRATION);
    expect(alvo(id)).toBe(`${CONTATO}|${AGENTE}`);
  });

  it("apagar o contato solta o ponteiro e mantém o alerta", () => {
    const apagavel = "10310000-0000-4000-8000-0000000000f1";
    sql(`insert into public.contacts (id, organization_id, display_name) values ('${apagavel}', '${ORG}', 'Apagável');`);
    const id = criarAlerta({ refKind: "contact", refId: apagavel });
    expect(alvo(id).startsWith(apagavel)).toBe(true);
    sql(`delete from public.contacts where id = '${apagavel}';`);
    expect(alvo(id)).toBe("-|-");
  });
});
