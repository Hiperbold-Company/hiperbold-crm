import { beforeAll, describe, expect, it } from "vitest";

import { sql } from "./gov-helpers";

/**
 * Migration 1040: `fn_tempo_primeira_resposta` — a média da 1ª resposta humana da
 * ORGANIZAÇÃO no período (cartão "Tempo de resposta" de Atividades).
 *
 * Contra o banco real do baseline, com timestamps literais:
 *   - a média e a contagem de pares batem com o cálculo à mão;
 *   - bot (sent_by_user_id nulo), resposta antes da pergunta e resposta fora da
 *     janela NÃO entram;
 *   - `p_owner` recorta o atendente e concorda com `fn_attendant_metrics` (a mesma
 *     regra, sem o group by);
 *   - outra organização não vaza;
 *   - sem par, a média é null (não medida), nunca 0;
 *   - `anon` não executa.
 *
 * Namespace c1040… (exclusivo deste arquivo). Sem PII: @invariant.test.
 */

const ORG = "c1040000-0000-4000-8000-000000000001";
const ORG_B = "c1040000-0000-4000-8000-000000000002";
const A = "c1040111-0000-4000-8000-000000000001";
const B = "c1040111-0000-4000-8000-000000000002";
const SESSION = "c1040222-0000-4000-8000-000000000001";
const SESSION_B = "c1040222-0000-4000-8000-000000000002";

const CT = (n: number) => `('c1040444-0000-4000-8000-00000000000${n}')::uuid`;
const CV = (n: number) => `('c1040555-0000-4000-8000-00000000000${n}')::uuid`;

const DE = "2026-07-01T00:00:00+00";
const ATE = "2026-07-31T00:00:00+00";

function msg(org: string, sess: string, cv: number, ct: number, dir: string, via: string, by: string | null, at: string) {
  return `('${org}', ${CV(cv)}, '${sess}', ${CT(ct)}, 'text', '${dir}', '${via}', ${by ? `'${by}'` : "null"}, '${at}')`;
}

beforeAll(() => {
  sql(`
    insert into auth.users (id, email) values
      ('${A}', 'r1040-a@invariant.test'),
      ('${B}', 'r1040-b@invariant.test')
    on conflict do nothing;

    insert into public.organizations (id, slug, legal_name, display_name) values
      ('${ORG}',   'r1040-a', 'R1040 A', 'R1040 A'),
      ('${ORG_B}', 'r1040-b', 'R1040 B', 'R1040 B')
    on conflict do nothing;

    insert into public.channel_sessions (id, organization_id, waha_session_name, webhook_secret_encrypted, display_name) values
      ('${SESSION}',   '${ORG}',   'r1040-s1', '\\x00'::bytea, 'Numero 1040 A'),
      ('${SESSION_B}', '${ORG_B}', 'r1040-s2', '\\x00'::bytea, 'Numero 1040 B');

    insert into public.contacts (id, organization_id, display_name) values
      ${[1, 2, 3, 4, 5].map((n) => `(${CT(n)}, '${ORG}', 'R1040 Contato ${n}')`).join(",\n      ")},
      (${CT(6)}, '${ORG_B}', 'R1040 Contato 6');

    insert into public.conversations
      (id, organization_id, contact_id, channel_session_id, status, assigned_to_user_id, assigned_at, assignee_kind)
    values
      (${CV(1)}, '${ORG}',   ${CT(1)}, '${SESSION}',   'claimed', '${A}', '2026-07-10T10:00:00+00', 'user'),
      (${CV(2)}, '${ORG}',   ${CT(2)}, '${SESSION}',   'claimed', '${B}', '2026-07-10T11:00:00+00', 'user'),
      (${CV(3)}, '${ORG}',   ${CT(3)}, '${SESSION}',   'claimed', '${A}', '2026-07-10T12:00:00+00', 'user'),
      (${CV(4)}, '${ORG}',   ${CT(4)}, '${SESSION}',   'claimed', '${A}', '2026-07-10T13:00:00+00', 'user'),
      (${CV(5)}, '${ORG}',   ${CT(5)}, '${SESSION}',   'claimed', '${A}', '2026-07-10T14:00:00+00', 'user'),
      (${CV(6)}, '${ORG_B}', ${CT(6)}, '${SESSION_B}', 'claimed', '${A}', '2026-07-10T15:00:00+00', 'user');

    insert into public.messages
      (organization_id, conversation_id, channel_session_id, contact_id, type, direction, sent_via, sent_by_user_id, sent_at)
    values
      -- 1: A responde em 120 s
      ${msg(ORG, SESSION, 1, 1, "inbound", "crm", null, "2026-07-10T10:00:00+00")},
      ${msg(ORG, SESSION, 1, 1, "outbound", "user", A, "2026-07-10T10:02:00+00")},
      -- 2: B responde em 360 s
      ${msg(ORG, SESSION, 2, 2, "inbound", "crm", null, "2026-07-10T11:00:00+00")},
      ${msg(ORG, SESSION, 2, 2, "outbound", "user", B, "2026-07-10T11:06:00+00")},
      -- 3: só o bot respondeu: fora
      ${msg(ORG, SESSION, 3, 3, "inbound", "crm", null, "2026-07-10T12:00:00+00")},
      ${msg(ORG, SESSION, 3, 3, "outbound", "ai", null, "2026-07-10T12:00:10+00")},
      -- 4: a resposta humana é ANTERIOR à pergunta: fora
      ${msg(ORG, SESSION, 4, 4, "outbound", "user", A, "2026-07-10T12:50:00+00")},
      ${msg(ORG, SESSION, 4, 4, "inbound", "crm", null, "2026-07-10T13:00:00+00")},
      -- 5: a resposta cai DEPOIS da janela: fora
      ${msg(ORG, SESSION, 5, 5, "inbound", "crm", null, "2026-07-30T23:00:00+00")},
      ${msg(ORG, SESSION, 5, 5, "outbound", "user", A, "2026-08-02T10:00:00+00")},
      -- 6: outra organização, 10 s: não pode vazar
      ${msg(ORG_B, SESSION_B, 6, 6, "inbound", "crm", null, "2026-07-10T15:00:00+00")},
      ${msg(ORG_B, SESSION_B, 6, 6, "outbound", "user", A, "2026-07-10T15:00:10+00")};
  `);
});

function chamar(org: string, de: string, ate: string, owner: string | null): { media: number | null; pares: number } {
  const ownerSql = owner ? `'${owner}'::uuid` : "null";
  const out = sql(
    `select coalesce(media_segundos::text, 'null') || '|' || pares from public.fn_tempo_primeira_resposta('${org}', '${de}', '${ate}', ${ownerSql});`,
  );
  const [media, pares] = out.split("|");
  return { media: media === "null" ? null : Number(media), pares: Number(pares) };
}

describe("fn_tempo_primeira_resposta (1040)", () => {
  it("média e pares da organização: só entram 1ª respostas humanas válidas da janela", () => {
    expect(chamar(ORG, DE, ATE, null)).toEqual({ media: 240, pares: 2 });
  });

  it("p_owner recorta o atendente", () => {
    expect(chamar(ORG, DE, ATE, A)).toEqual({ media: 120, pares: 1 });
    expect(chamar(ORG, DE, ATE, B)).toEqual({ media: 360, pares: 1 });
  });

  it("concorda com a média por atendente de fn_attendant_metrics", () => {
    const out = sql(`
      select (a->>'avg_first_response_seconds')::numeric
      from jsonb_array_elements(
        public.fn_attendant_metrics('${ORG}', '${DE}', '${ATE}', '${A}')->'attendants'
      ) a
      where a->>'user_id' = '${A}';
    `);
    expect(Number(out)).toBe(120);
  });

  it("não vaza entre organizações", () => {
    expect(chamar(ORG_B, DE, ATE, null)).toEqual({ media: 10, pares: 1 });
  });

  it("sem par na janela: média null e 0 pares, nunca 0", () => {
    expect(chamar(ORG, "2026-01-01T00:00:00+00", "2026-01-02T00:00:00+00", null)).toEqual({
      media: null,
      pares: 0,
    });
  });

  it("anon não executa; authenticated e service_role sim", () => {
    const out = sql(`
      select has_function_privilege('anon', 'public.fn_tempo_primeira_resposta(uuid, timestamptz, timestamptz, uuid)', 'execute')
        || '|' || has_function_privilege('authenticated', 'public.fn_tempo_primeira_resposta(uuid, timestamptz, timestamptz, uuid)', 'execute')
        || '|' || has_function_privilege('service_role', 'public.fn_tempo_primeira_resposta(uuid, timestamptz, timestamptz, uuid)', 'execute');
    `);
    expect(out).toBe("false|true|true");
  });
});
