import { describe, expect, it } from "vitest";

import { motivoDoErro, sql } from "./psql-transporte";

/**
 * Migration 1269 (D-258): a sessão perdeu DELETE em `messages`, e as duas exclusões de contato que
 * a sessão chama (`fn_apagar_contato_com_historico`, DELETE /contacts/{id}; e
 * `fn_excluir_contatos_em_lote`, POST /contacts/bulk-delete) passaram a SECURITY DEFINER. Dono da
 * função ignora RLS, então a autorização que a RLS dava mora agora no corpo — e é ela que se mede:
 *
 *   - de OUTRA organização a chamada não apaga nada (a individual devolve false = 404; o lote
 *     recusa 42501 `insufficient_role`);
 *   - o viewer também não (abaixo do papel da rota);
 *   - o papel exigido (agent na individual, manager no lote) apaga a ficha E as mensagens;
 *   - conversa fora do alcance de quem pede barra a exclusão (42501).
 *
 * Sabotagem: tirar do corpo a conferência de organização ou de papel deixa os casos de recusa
 * vermelhos — como definer, a função apagaria qualquer contato de qualquer empresa.
 *
 * Roda via `pnpm test:db tests/invariants/exclusao-de-contato-definer.test.ts`.
 */

const MARCA = "SONDA|";
const U = (n: number) => `1269b000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const ORG = U(1);
const ORG_B = U(2);
const AGENTE = U(3);
const VIEWER = U(4);
const GERENTE = U(5);
const DE_FORA = U(6);
const COLEGA = U(7);
const SESSAO = U(10);
const CONTATO = U(11);
const CONTATO_DA_COLEGA = U(12);
const CONVERSA = U(13);
const CONVERSA_DA_COLEGA = U(14);
const MENSAGEM = U(15);
const MENSAGEM_DA_COLEGA = U(16);
/** Mensagem do CONTATO gravada na conversa da colega (fusão, grupo): só existe no caso que a semeia. */
const MENSAGEM_NA_CONVERSA_DA_COLEGA = U(17);

const como = (quem: string) => `set local role authenticated;
  select set_config('request.jwt.claims', '{"sub":"${quem}","role":"authenticated","aal":"aal2"}', true);`;

const fixture = `
  insert into auth.users (id, email) values
    ('${AGENTE}', 'agente-i1269b@invariant.test'),
    ('${VIEWER}', 'viewer-i1269b@invariant.test'),
    ('${GERENTE}', 'gerente-i1269b@invariant.test'),
    ('${DE_FORA}', 'defora-i1269b@invariant.test'),
    ('${COLEGA}', 'colega-i1269b@invariant.test')
    on conflict (id) do nothing;
  insert into public.organizations (id, slug, legal_name, display_name, settings) values
    ('${ORG}', 'i1269b', 'i1269b LTDA', 'i1269b', '{"visibility_mode":"own"}'::jsonb),
    ('${ORG_B}', 'i1269b-b', 'i1269b B LTDA', 'i1269b B', '{}'::jsonb)
    on conflict (id) do nothing;
  insert into public.user_organizations (user_id, organization_id, role, accepted_at) values
    ('${AGENTE}', '${ORG}', 'agent', now()),
    ('${COLEGA}', '${ORG}', 'agent', now()),
    ('${VIEWER}', '${ORG}', 'viewer', now()),
    ('${GERENTE}', '${ORG}', 'manager', now()),
    ('${DE_FORA}', '${ORG_B}', 'admin', now())
    on conflict do nothing;
  insert into public.channel_sessions (id, organization_id, waha_session_name, webhook_secret_encrypted)
    values ('${SESSAO}', '${ORG}', 'i1269b', '\\x00'::bytea) on conflict (id) do nothing;
  insert into public.contacts (id, organization_id, display_name) values
    ('${CONTATO}', '${ORG}', 'Contato 1269b'),
    ('${CONTATO_DA_COLEGA}', '${ORG}', 'Contato da colega 1269b')
    on conflict (id) do nothing;
  insert into public.conversations (id, organization_id, contact_id, channel_session_id, status, assigned_to_user_id, assignee_kind) values
    ('${CONVERSA}', '${ORG}', '${CONTATO}', '${SESSAO}', 'open', '${AGENTE}', 'user'),
    ('${CONVERSA_DA_COLEGA}', '${ORG}', '${CONTATO_DA_COLEGA}', '${SESSAO}', 'open', '${COLEGA}', 'user')
    on conflict (id) do nothing;
  insert into public.messages (id, organization_id, conversation_id, channel_session_id, contact_id, type, direction, status, body, sent_via) values
    ('${MENSAGEM}', '${ORG}', '${CONVERSA}', '${SESSAO}', '${CONTATO}', 'text', 'inbound', 'received', 'oi', 'external_device'),
    ('${MENSAGEM_DA_COLEGA}', '${ORG}', '${CONVERSA_DA_COLEGA}', '${SESSAO}', '${CONTATO_DA_COLEGA}', 'text', 'inbound', 'received', 'oi', 'external_device');
`;

/** Chama como `quem` e devolve o retorno e o que sobrou do contato (ficha, mensagens), na MESMA transação. */
function chamar(quem: string, chamada: string, contato = CONTATO): { retorno: string; ficha: string; mensagens: string } {
  const linhas = sql(`begin;
    ${fixture}
    ${como(quem)}
    select '${MARCA}retorno=' || coalesce((${chamada})::text, 'null');
    reset role;
    select '${MARCA}ficha=' || count(*) from public.contacts where id = '${contato}';
    select '${MARCA}mensagens=' || count(*) from public.messages where contact_id = '${contato}';
    rollback;`)
    .split("\n")
    .filter((l) => l.startsWith(MARCA))
    .map((l) => l.slice(MARCA.length));
  const valor = (chave: string) => (linhas.find((l) => l.startsWith(`${chave}=`)) ?? "").slice(chave.length + 1);
  return { retorno: valor("retorno"), ficha: valor("ficha"), mensagens: valor("mensagens") };
}

function erroDe(quem: string, chamada: string): string {
  try {
    sql(`begin; ${fixture} ${como(quem)} select ${chamada}; rollback;`);
    return "";
  } catch (err) {
    return motivoDoErro(err);
  }
}

const individual = (contato = CONTATO, org = ORG) =>
  `public.fn_apagar_contato_com_historico('${contato}'::uuid, '${org}'::uuid)`;
const lote = (contato = CONTATO, org = ORG) =>
  `public.fn_excluir_contatos_em_lote('${org}'::uuid, array['${contato}']::uuid[])`;

describe("1269 — exclusão de contato como definer confere organização, papel e alcance", () => {
  it("catálogo: as duas são security definer, sem EXECUTE para anon", () => {
    expect(
      sql(`select string_agg(p.proname || '=' || p.prosecdef::text || '/' || has_function_privilege('anon', p.oid, 'EXECUTE')::text, ',' order by p.proname)
             from pg_proc p join pg_namespace n on n.oid = p.pronamespace
            where n.nspname = 'public' and p.proname in ('fn_apagar_contato_com_historico', 'fn_excluir_contatos_em_lote');`),
    ).toBe("fn_apagar_contato_com_historico=true/false,fn_excluir_contatos_em_lote=true/false");
  });

  describe("individual (DELETE /contacts/{id}, papel agent)", () => {
    it("o agent da organização apaga a ficha e as mensagens", () => {
      expect(chamar(AGENTE, individual())).toEqual({ retorno: "true", ficha: "0", mensagens: "0" });
    });

    it("o viewer não apaga: false, e tudo fica", () => {
      expect(chamar(VIEWER, individual())).toEqual({ retorno: "false", ficha: "1", mensagens: "1" });
    });

    it("de outra organização não apaga: false, e tudo fica", () => {
      expect(chamar(DE_FORA, individual())).toEqual({ retorno: "false", ficha: "1", mensagens: "1" });
    });

    it("conversa que o agent não enxerga (visibility_mode own) barra a exclusão", () => {
      expect(erroDe(AGENTE, individual(CONTATO_DA_COLEGA))).toContain("conversa_fora_do_alcance");
    });
  });

// Mensagem ENVIADA: a recebida de um contato na conversa de outro o banco já recusa
// (`service_scope_mismatch`, em `fn_service_inbound`), e o caso nunca chegaria à exclusão.
const mensagemNaConversaDaColega = `
  insert into public.messages (id, organization_id, conversation_id, channel_session_id, contact_id, type, direction, status, body, sent_via)
    values ('${MENSAGEM_NA_CONVERSA_DA_COLEGA}', '${ORG}', '${CONVERSA_DA_COLEGA}', '${SESSAO}', '${CONTATO}', 'text', 'outbound', 'sent', 'oi', 'external_device');`;

function erroComMensagemNaConversaDaColega(quem: string, chamada: string): string {
  try {
    sql(`begin; ${fixture} ${mensagemNaConversaDaColega} ${como(quem)} select ${chamada}; rollback;`);
    return "";
  } catch (err) {
    return motivoDoErro(err);
  }
}

describe("1269 — a visibilidade se mede pela conversa de CADA mensagem que vai sair", () => {
  // O contato tem a própria conversa visível ao agent, mas uma mensagem dele está na conversa da
  // colega (visibility own). Conferir só as conversas DO contato deixaria essa mensagem sair.
  it("individual: o agent é recusado", () => {
    expect(erroComMensagemNaConversaDaColega(AGENTE, individual())).toContain("conversa_fora_do_alcance");
  });

  it("controle: sem essa mensagem, o mesmo agent apaga", () => {
    expect(chamar(AGENTE, individual()).retorno).toBe("true");
  });

  it("lote: o gerente, que enxerga toda conversa, apaga mesmo com a mensagem na conversa da colega", () => {
    // O piso do lote é manager, e manager vê toda conversa: a recusa por alcance no lote só
    // apareceria com visibilidade restrita a gerente, que o produto não tem. Este é o controle.
    expect(erroComMensagemNaConversaDaColega(GERENTE, lote())).toBe("");
  });
});

  describe("lote (POST /contacts/bulk-delete, papel manager)", () => {
    it("o manager da organização apaga a ficha e as mensagens", () => {
      expect(chamar(GERENTE, lote())).toEqual({ retorno: `{${CONTATO}}`, ficha: "0", mensagens: "0" });
    });

    it("o agent (abaixo do piso) é recusado", () => {
      expect(erroDe(AGENTE, lote())).toContain("insufficient_role");
    });

    it("o viewer é recusado", () => {
      expect(erroDe(VIEWER, lote())).toContain("insufficient_role");
    });

    it("de outra organização é recusado", () => {
      expect(erroDe(DE_FORA, lote())).toContain("insufficient_role");
    });
  });
});
