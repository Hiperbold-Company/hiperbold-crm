import { beforeAll, beforeEach, describe, expect, it } from "vitest";

import { lastLine, sql } from "./gov-helpers";

/**
 * A DEVOLUÇÃO AO AUTOMÁTICO MESCLA SÓ `ia_retomada` NO METADATA (migration 1267, D-250).
 *
 * `devolverAtendimentoAoAgente` lia `conversations.metadata` no começo e gravava o
 * objeto lido, com a marca por cima, várias chamadas depois. Uma passagem para
 * humano que escrevesse no meio (`aviso_handoff_episodio`,
 * `aviso_handoff_solicitado`, `handoff_tecnico`) era revertida. A escrita agora é
 * `fn_conversa_devolvida_ao_agente`, e o jsonb recebe só a chave da retomada.
 *
 * Aqui a função roda no Postgres do harness. As chaves "da passagem" já estão na
 * linha quando a devolução escreve — é o estado do banco depois da corrida, e o
 * que se mede é se a escrita as preserva.
 *
 * ─── SABOTAGEM ──────────────────────────────────────────────────────────────
 *   - trocar o `||` por `metadata = jsonb_build_object('ia_retomada', ...)`:
 *     fica vermelho "preserva as chaves da passagem".
 *   - tirar `and organization_id = p_organization_id` do `where`: fica vermelho
 *     "outra organização não alcança a conversa".
 *   - tirar `and assigned_to_user_id is null`: fica vermelho "conversa com dono".
 *   - tirar a guarda `fn_role_at_least(..., 'agent')`: fica vermelho "viewer".
 *   - tirar a guarda de visibilidade: fica vermelho "agent sem visão".
 *   - voltar a aceitar participante (ramo `conversation_participants`): fica
 *     vermelho "participante convidado".
 *   - tirar `fn_session_mfa_proven()`: fica vermelho "aal1 com fator verificado".
 *   - tirar a lista fechada de `p_status` ou de `p_por`: fica vermelho "valores
 *     fora do conjunto".
 *   - tirar a linha de `last_outbound_at` do relógio: fica vermelho "relógio".
 *   - esquecer o `revoke ... from public, anon`: fica vermelho "privilégios".
 *
 * Namespace próprio (dddddddd-…-1267): o seed compartilhado não é tocado.
 */

const ORG = "dddddddd-0000-4000-8000-000000001267";
const ORG_B = "dddddddd-0000-4000-8000-000000002267";
const AGENTE = "dddddddd-1111-4000-8000-000000001267";
const GERENTE = "dddddddd-1111-4000-8000-000000002267";
const OBSERVADOR = "dddddddd-1111-4000-8000-000000003267";
const AGENTE_B = "dddddddd-1111-4000-8000-000000004267";
const SESSAO = "dddddddd-2222-4000-8000-000000001267";
const CONTATO = "dddddddd-3333-4000-8000-000000001267";
const CONV = "dddddddd-4444-4000-8000-000000001267";
const FATOR = "dddddddd-5555-4000-8000-000000001267";

const DA_PASSAGEM = `'{"aviso_handoff_episodio":"ep-novo","aviso_handoff_solicitado":"ep-novo","handoff_tecnico":{"motivo":"x"},"ia_retomada":{"em":"2026-01-01T00:00:00.000Z","por":"automatica"}}'::jsonb`;

beforeAll(() => {
  sql(`
    insert into auth.users (id, email) values
      ('${AGENTE}', 'inv-1267-agente@invariant.test'),
      ('${GERENTE}', 'inv-1267-gerente@invariant.test'),
      ('${OBSERVADOR}', 'inv-1267-observador@invariant.test'),
      ('${AGENTE_B}', 'inv-1267-agente-b@invariant.test')
      on conflict do nothing;
    insert into public.organizations (id, slug, legal_name, display_name, settings)
      values ('${ORG}', 'inv-1267', 'inv-1267', 'inv-1267', '{"visibility_mode":"own"}'::jsonb),
             ('${ORG_B}', 'inv-1267-b', 'inv-1267-b', 'inv-1267-b', '{}'::jsonb)
      on conflict do nothing;
    insert into public.user_organizations (user_id, organization_id, role, accepted_at) values
      ('${AGENTE}', '${ORG}', 'agent', now()),
      ('${GERENTE}', '${ORG}', 'manager', now()),
      ('${OBSERVADOR}', '${ORG}', 'viewer', now()),
      ('${AGENTE_B}', '${ORG_B}', 'agent', now())
      on conflict do nothing;
    do $seed$ begin
      insert into public.channel_sessions (id, organization_id, waha_session_name, webhook_secret_encrypted)
        values ('${SESSAO}', '${ORG}', 'inv-1267', '\\x00'::bytea);
    exception when unique_violation then null; end $seed$;
    insert into public.contacts (id, organization_id, display_name)
      values ('${CONTATO}', '${ORG}', 'Contato 1267') on conflict do nothing;
  `);
});

/** A conversa como uma passagem a deixou: silenciada, sem dono, com as chaves dela. */
function conversaDepoisDaPassagem(
  { metadata = DA_PASSAGEM, dono = "null", ultimaSaida = "now() - interval '3 hours'" }:
    { metadata?: string; dono?: string; ultimaSaida?: string } = {},
): void {
  sql(`
    insert into public.conversations
        (id, organization_id, contact_id, channel_session_id, status, assigned_to_user_id,
         assignee_kind, bot_silenced_until, last_handoff_at, last_handoff_reason,
         assigned_at, last_outbound_at, metadata)
      values ('${CONV}', '${ORG}', '${CONTATO}', '${SESSAO}', 'pending', ${dono},
              case when ${dono} is null then null else 'user' end, 'infinity',
              now() - interval '3 hours', 'pediu humano', now() - interval '3 hours',
              ${ultimaSaida}, ${metadata})
      on conflict (id) do update set
        status = excluded.status,
        assigned_to_user_id = excluded.assigned_to_user_id,
        assignee_kind = excluded.assignee_kind,
        bot_silenced_until = excluded.bot_silenced_until,
        last_handoff_at = excluded.last_handoff_at,
        last_handoff_reason = excluded.last_handoff_reason,
        assigned_at = excluded.assigned_at,
        last_outbound_at = excluded.last_outbound_at,
        metadata = excluded.metadata;
  `);
}

/** Chama a função; `null` quando ela não escreveu. */
function devolver(
  {
    org = ORG,
    como,
    corte,
    status = "ai_handling",
    por = "pessoa",
    aal = "aal1",
    antes = "",
    desfazer = false,
  }: {
    org?: string;
    como?: string;
    corte?: string;
    status?: string;
    por?: string;
    aal?: string;
    /** SQL rodado como postgres antes da chamada, na mesma transação. */
    antes?: string;
    /** `rollback` no fim: o que `antes` semeou não sobra para o caso seguinte. */
    desfazer?: boolean;
  } = {},
): string {
  const sessao = como
    ? `set local role authenticated;
       select set_config('request.jwt.claims', '{"sub":"${como}","aal":"${aal}"}', true) is not null;`
    : "";
  const relogio = corte ? `, ${corte}` : "";
  // A última linha do psql é a etiqueta do COMMIT/ROLLBACK; o resultado é a linha "R:".
  const saida = sql(`begin; ${antes} ${sessao}
      select 'R:' || coalesce(public.fn_conversa_devolvida_ao_agente(
        '${org}'::uuid, '${CONV}'::uuid, '${status}', '${por}'${relogio})::text, 'null');
      ${desfazer ? "rollback" : "commit"};`);
  const resultado = saida.split("\n").map((l) => l.trim()).filter((l) => l.startsWith("R:"));
  expect(resultado, `saída sem uma única linha de resultado: ${saida}`).toHaveLength(1);
  return resultado[0]!;
}

const linha = (expr: string): string =>
  lastLine(sql(`select ${expr} from public.conversations where id = '${CONV}';`));

const estado = (): string =>
  linha(`coalesce(assigned_to_user_id::text, '-') || '|' || coalesce(assignee_kind, '-') || '|'
         || coalesce(bot_silenced_until::text, '-') || '|' || status || '|' || metadata::text`);

beforeEach(() => conversaDepoisDaPassagem());

describe("fn_conversa_devolvida_ao_agente", () => {
  it("preserva as chaves da passagem e troca só ia_retomada", () => {
    expect(devolver()).toBe(`R:${CONV}`);
    expect(linha(`metadata->>'aviso_handoff_episodio'`)).toBe("ep-novo");
    expect(linha(`metadata->>'aviso_handoff_solicitado'`)).toBe("ep-novo");
    expect(linha(`metadata->'handoff_tecnico'->>'motivo'`)).toBe("x");
    // `em` sai do relógio do banco, nesta escrita.
    expect(linha(`((metadata->'ia_retomada'->>'em')::timestamptz > now() - interval '1 minute')::text`)).toBe(
      "true",
    );
    expect(linha(`metadata->'ia_retomada'->>'por'`)).toBe("pessoa");
    // O resto da devolução, na mesma escrita.
    expect(
      linha(`coalesce(bot_silenced_until::text, '-') || '|' || assignee_kind || '|' || status
             || '|' || coalesce(last_handoff_at::text, '-') || '|' || coalesce(last_handoff_reason, '-')`),
    ).toBe("-|ai|ai_handling|-|-");
  });

  it("metadata vazio vira só a marca", () => {
    conversaDepoisDaPassagem({ metadata: "'{}'::jsonb" });
    expect(devolver()).toBe(`R:${CONV}`);
    expect(linha(`(select string_agg(k, ',' order by k) from jsonb_object_keys(metadata) k)`)).toBe(
      "ia_retomada",
    );
  });

  it("outra organização não alcança a conversa: null e a linha intacta", () => {
    const antes = estado();
    expect(devolver({ org: ORG_B })).toBe("R:null");
    expect(estado()).toBe(antes);
  });

  it("conversa com dono: null e a linha intacta", () => {
    conversaDepoisDaPassagem({ dono: `'${AGENTE}'::uuid` });
    const antes = estado();
    expect(devolver()).toBe("R:null");
    expect(estado()).toBe(antes);
  });

  it("relógio: saída depois do corte recusa; antes do corte devolve", () => {
    conversaDepoisDaPassagem({ ultimaSaida: "now() - interval '1 minute'" });
    const antes = estado();
    expect(devolver({ corte: "now() - interval '1 hour'" })).toBe("R:null");
    expect(estado()).toBe(antes);

    conversaDepoisDaPassagem({ ultimaSaida: "now() - interval '2 hours'" });
    expect(devolver({ corte: "now() - interval '1 hour'" })).toBe(`R:${CONV}`);
  });

  it("sessão de agent de OUTRA organização: null e a linha intacta", () => {
    const antes = estado();
    expect(devolver({ como: AGENTE_B })).toBe("R:null");
    expect(estado()).toBe(antes);
  });

  it("sessão de viewer da organização: null (exige agent+)", () => {
    const antes = estado();
    expect(devolver({ como: OBSERVADOR })).toBe("R:null");
    expect(estado()).toBe(antes);
  });

  it("sessão de agent sem visão da conversa ('só os meus', sem dono): null", () => {
    const antes = estado();
    expect(devolver({ como: AGENTE })).toBe("R:null");
    expect(estado()).toBe(antes);
  });

  it("participante convidado em empresa 'só os meus', conversa sem dono: null", () => {
    const antes = estado();
    expect(
      devolver({
        como: AGENTE,
        antes: `insert into public.conversation_participants
                  (organization_id, conversation_id, user_id, invited_by, joined_at, left_at)
                  values ('${ORG}', '${CONV}', '${AGENTE}', '${GERENTE}', now(), null)
                  on conflict (conversation_id, user_id) do update set left_at = null;`,
        desfazer: true,
      }),
    ).toBe("R:null");
    expect(estado()).toBe(antes);
  });

  it("aal1 com fator verificado: null; a mesma sessão em aal2 devolve", () => {
    const fator = `insert into auth.mfa_factors (id, user_id, status, factor_type)
                     values ('${FATOR}', '${GERENTE}', 'verified', 'totp');`;
    const antes = estado();
    expect(devolver({ como: GERENTE, antes: fator, desfazer: true })).toBe("R:null");
    expect(estado()).toBe(antes);
    expect(devolver({ como: GERENTE, aal: "aal2", antes: fator, desfazer: true })).toBe(`R:${CONV}`);
  });

  it("valores fora do conjunto: status e autor da marca são recusados", () => {
    const antes = estado();
    expect(devolver({ status: "open" })).toBe("R:null");
    expect(devolver({ status: "pending" })).toBe("R:null");
    expect(devolver({ por: "hacker" })).toBe("R:null");
    expect(estado()).toBe(antes);
    // Controle: os valores que a devolução usa passam.
    expect(devolver({ status: "closed", por: "automatica" })).toBe(`R:${CONV}`);
    expect(linha(`status || '|' || (metadata->'ia_retomada'->>'por')`)).toBe("closed|automatica");
  });

  it("CONTROLE: sessão de gerente da organização devolve e preserva as chaves", () => {
    expect(devolver({ como: GERENTE })).toBe(`R:${CONV}`);
    expect(linha(`metadata->>'aviso_handoff_episodio'`)).toBe("ep-novo");
    expect(linha(`assignee_kind`)).toBe("ai");
  });

  it("privilégios: anon não executa; authenticated e service_role executam", () => {
    const sig = "public.fn_conversa_devolvida_ao_agente(uuid, uuid, text, text, timestamptz)";
    expect(
      lastLine(
        sql(`select has_function_privilege('anon', '${sig}', 'execute')::text || ','
                 || has_function_privilege('authenticated', '${sig}', 'execute')::text || ','
                 || has_function_privilege('service_role', '${sig}', 'execute')::text || ','
                 || (select prosecdef::text from pg_proc where oid = '${sig}'::regprocedure);`),
      ),
    ).toBe("false,true,true,true");
  });

  it("search_path fixado com pg_temp por último", () => {
    expect(
      lastLine(
        sql(`select array_to_string(proconfig, ';') from pg_proc p join pg_namespace n on n.oid = p.pronamespace
              where n.nspname = 'public' and p.proname = 'fn_conversa_devolvida_ao_agente';`),
      ),
    ).toBe("search_path=public, pg_temp");
  });
});
