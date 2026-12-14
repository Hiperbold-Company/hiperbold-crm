/**
 * A BUSCA DO INBOX (`fn_mensagens_da_busca`, migration 1237) TAMBÉM EXIGE A PROVA DE MFA DA 1006.
 *
 * A função é `security definer`: roda como dono, fora da RLS de `messages` — e portanto fora da
 * política RESTRICTIVE `sessao_com_prova_de_mfa` (migration 1006). Sem a trava no corpo, uma sessão aal1
 * de quem TEM fator TOTP verificado chamava a RPC pelo PostgREST e recebia os ids das mensagens que
 * casam o termo — um oráculo de conteúdo ("existe mensagem com a palavra X?") que a 1006 fechou para
 * a leitura direta.
 *
 * O teste chama a FUNÇÃO diretamente, como `authenticated`. Medir pela releitura de `messages` seria
 * verde sem a correção: a RLS de `messages` já devolve zero no aal1.
 *
 * Sabotagem: tirar o `fn_session_mfa_proven()` do corpo da função deixa o primeiro caso VERMELHO.
 *
 * Roda via `pnpm test:db tests/invariants/busca-do-inbox-exige-prova-de-mfa.test.ts`.
 */
import { beforeAll, describe, expect, it } from "vitest";

import { sql } from "./psql-transporte";

const ORG = "12370001-a5aa-4000-8000-000000000001";
const COM_FATOR = "12370001-b0b0-4000-8000-000000000001";
const SEM_FATOR = "12370001-b0b0-4000-8000-000000000002";
const FATOR = "12370001-f0f0-4000-8000-000000000001";
const SESSAO = "12370001-5e55-4000-8000-000000000001";
const CONTATO = "12370001-c0c0-4000-8000-000000000001";
const CONVERSA = "12370001-c0c0-4000-8000-000000000002";
const MENSAGEM = "12370001-c0c0-4000-8000-000000000003";
const TERMO = "pitanga-com-fator-1237";

/** Roda `corpo` como `authenticated`, com o JWT do usuário no nível `aal` dado; devolve a última linha. */
function como(usuario: string, aal: "aal1" | "aal2", corpo: string): string {
  const saida = sql(`
    set role authenticated;
    select set_config('request.jwt.claims', '{"sub":"${usuario}","role":"authenticated","aal":"${aal}"}', false);
    ${corpo}
  `);
  return saida.split("\n").pop() ?? "";
}

const buscar = `select coalesce(string_agg(message_id::text, ','), 'NENHUM') from public.fn_mensagens_da_busca('${ORG}'::uuid, '${TERMO}', 50);`;

beforeAll(() => {
  sql(`
    insert into auth.users (id, email) values
      ('${COM_FATOR}', 'fator-1237@invariant.test'),
      ('${SEM_FATOR}', 'sem-fator-1237@invariant.test')
      on conflict (id) do nothing;

    insert into public.organizations (id, slug, legal_name, display_name) values
      ('${ORG}', 'mfa-busca-1237', 'MFA busca 1237', 'MFA busca 1237')
      on conflict (id) do nothing;

    insert into public.user_organizations (user_id, organization_id, role, accepted_at) values
      ('${COM_FATOR}', '${ORG}', 'admin', now()),
      ('${SEM_FATOR}', '${ORG}', 'admin', now())
      on conflict do nothing;

    insert into auth.mfa_factors (id, user_id, status, factor_type) values
      ('${FATOR}', '${COM_FATOR}', 'verified', 'totp')
      on conflict (id) do nothing;

    do $seed$ begin
      insert into public.channel_sessions (id, organization_id, waha_session_name, webhook_secret_encrypted)
        values ('${SESSAO}', '${ORG}', 'mfa-busca-1237', '\\x00'::bytea);
    exception when unique_violation then null; end $seed$;

    insert into public.contacts (id, organization_id, display_name)
      values ('${CONTATO}', '${ORG}', 'Contato 1237') on conflict do nothing;

    insert into public.conversations (id, organization_id, contact_id, channel_session_id, status)
      values ('${CONVERSA}', '${ORG}', '${CONTATO}', '${SESSAO}', 'open') on conflict (id) do nothing;

    insert into public.messages
        (id, organization_id, conversation_id, channel_session_id, contact_id, type, direction, body)
      values ('${MENSAGEM}', '${ORG}', '${CONVERSA}', '${SESSAO}', '${CONTATO}', 'text', 'inbound', 'tem ${TERMO} aqui')
      on conflict (id) do nothing;
  `);
});

describe("fn_mensagens_da_busca: a sessão aal1 de quem tem fator não recebe id nenhum", () => {
  it("admin com fator TOTP verificado, em aal1: vazio", () => {
    expect(como(COM_FATOR, "aal1", buscar)).toBe("NENHUM");
  });

  it("CONTROLE POSITIVO: o mesmo admin, em aal2, recebe a mensagem", () => {
    expect(como(COM_FATOR, "aal2", buscar)).toBe(MENSAGEM);
  });

  it("quem não tem fator, em aal1, busca como antes (a verificação é opcional)", () => {
    expect(como(SEM_FATOR, "aal1", buscar)).toBe(MENSAGEM);
  });

  it("service_role (sem auth.uid(): worker, MCP) não muda", () => {
    expect(sql(`set role service_role; ${buscar}`).split("\n").pop()).toBe(MENSAGEM);
  });
});
