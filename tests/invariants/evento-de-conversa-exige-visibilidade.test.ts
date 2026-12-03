import { beforeAll, describe, expect, it } from "vitest";

import { sql } from "./gov-helpers";
import { motivoDoErro } from "./psql-transporte";

/**
 * 1076 — evento de CONVERSA, MENSAGEM e CONTATO pedido por login exige ENXERGAR o alvo.
 *
 * Mesmo molde da 1071 (`evento-de-negocio-exige-visibilidade.test.ts`). `emit_event` tem
 * grant para `authenticated`; numa empresa em modo `own` (cada atendente vê só as próprias
 * conversas) um agent emitia `conversation.*` para a conversa de um colega e disparava regra,
 * follow-up e mensagem para ela. A régua é a de `conversations_select`:
 * `fn_can_view_conversation` ou participante ativo.
 *
 * Controles: a própria conversa passa; o gerente passa; o participante passa; `service_role`
 * passa; o gatilho não é calado; em empresa `all` o agent emite como antes; e a transferência
 * legítima continua emitindo na ordem real da rota (`fn_conversation_assign` pela sessão, DEPOIS
 * `emit_event('conversation.transferred')`, quando quem transferiu já não vê a conversa).
 *
 * Namespace próprio (dddddddd-…-1076) e organizações próprias: o seed compartilhado não é tocado.
 */

const ORG_OWN = "dddddddd-0000-4000-8000-000000001076";
const ORG_ALL = "dddddddd-0000-4000-8000-000000002076";
const ORG_OUTRA = "dddddddd-0000-4000-8000-000000003076";

const AGENT_A = "dddddddd-1111-4000-8000-000000001076";
const AGENT_B = "dddddddd-1111-4000-8000-000000002076";
const GERENTE = "dddddddd-1111-4000-8000-000000003076";
const AGENT_C = "dddddddd-1111-4000-8000-000000004076";
const AGENT_D = "dddddddd-1111-4000-8000-000000005076";
const ESTRANHO = "dddddddd-1111-4000-8000-000000006076";
const AGENT_P = "dddddddd-1111-4000-8000-000000007076";

const SESSAO = (org: string) => org.replace("-0000-", "-2222-");

const CONTATO_A = "dddddddd-3333-4000-8000-000000001076";
const CONTATO_B = "dddddddd-3333-4000-8000-000000002076";
const CONTATO_D = "dddddddd-3333-4000-8000-000000003076";
const CONTATO_OUTRA = "dddddddd-3333-4000-8000-000000004076";
const CONTATO_T = "dddddddd-3333-4000-8000-000000005076";
const CONTATO_V = "dddddddd-3333-4000-8000-000000006076";
const CONTATO_R = "dddddddd-3333-4000-8000-000000007076";
const CONTATO_INEXISTENTE = "dddddddd-3333-4000-8000-000000009076";

/** Conversa de A, de B (com P como participante), de D (empresa all) e de outra empresa. */
const CONV_A = "dddddddd-4444-4000-8000-000000001076";
const CONV_B = "dddddddd-4444-4000-8000-000000002076";
const CONV_D = "dddddddd-4444-4000-8000-000000003076";
const CONV_OUTRA = "dddddddd-4444-4000-8000-000000004076";
/** De A, para a transferência pela sessão (cada caso roda em transação desfeita). */
const CONV_T = "dddddddd-4444-4000-8000-000000005076";
/** Já com B: A transferiu há 10 minutos (linha de atribuição envelhecida). */
const CONV_VELHA = "dddddddd-4444-4000-8000-000000006076";
/** Já com B: A transferiu há 30 s, mas o gerente reatribuiu depois. */
const CONV_REATRIBUIDA = "dddddddd-4444-4000-8000-000000007076";
const CONV_INEXISTENTE = "dddddddd-4444-4000-8000-000000009076";

const MSG_A = "dddddddd-5555-4000-8000-000000001076";
const MSG_B = "dddddddd-5555-4000-8000-000000002076";
const MSG_OUTRA = "dddddddd-5555-4000-8000-000000003076";

function seedOrg(org: string, slug: string, modo: string, membros: ReadonlyArray<readonly [string, string]>): string {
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
    do $seed$ begin
      insert into public.channel_sessions (id, organization_id, waha_session_name, webhook_secret_encrypted)
        values ('${SESSAO(org)}', '${org}', '${slug}', '\\x00'::bytea);
    exception when unique_violation then null; end $seed$;`;
}

function seedConversa(conv: string, org: string, contato: string, dono: string | null): string {
  return `
    insert into public.contacts (id, organization_id, display_name)
      values ('${contato}', '${org}', 'Contato 1076') on conflict do nothing;
    insert into public.conversations
        (id, organization_id, contact_id, channel_session_id, status, assigned_to_user_id)
      values ('${conv}', '${org}', '${contato}', '${SESSAO(org)}', 'open', ${dono ? `'${dono}'` : "null"})
      on conflict (id) do update set assigned_to_user_id = excluded.assigned_to_user_id;`;
}

function seedMensagem(msg: string, org: string, conv: string, contato: string): string {
  return `insert into public.messages
      (id, organization_id, conversation_id, channel_session_id, contact_id, type, direction, body)
    values ('${msg}', '${org}', '${conv}', '${SESSAO(org)}', '${contato}', 'text', 'inbound', 'sonda 1076')
    on conflict (id) do nothing;`;
}

beforeAll(() => {
  const usuarios = [AGENT_A, AGENT_B, GERENTE, AGENT_C, AGENT_D, ESTRANHO, AGENT_P]
    .map(
      (u, i) =>
        `insert into auth.users (id, email) values ('${u}', 'inv-1076-${i}@invariant.test') on conflict do nothing;`,
    )
    .join("\n");
  sql(`
    ${usuarios}
    ${seedOrg(ORG_OWN, "inv-1076-own", "own", [
      [AGENT_A, "agent"],
      [AGENT_B, "agent"],
      [GERENTE, "manager"],
      [AGENT_P, "agent"],
    ])}
    ${seedOrg(ORG_ALL, "inv-1076-all", "all", [
      [AGENT_C, "agent"],
      [AGENT_D, "agent"],
    ])}
    ${seedOrg(ORG_OUTRA, "inv-1076-outra", "all", [[ESTRANHO, "agent"]])}
    ${seedConversa(CONV_A, ORG_OWN, CONTATO_A, AGENT_A)}
    ${seedConversa(CONV_B, ORG_OWN, CONTATO_B, AGENT_B)}
    ${seedConversa(CONV_T, ORG_OWN, CONTATO_T, AGENT_A)}
    ${seedConversa(CONV_VELHA, ORG_OWN, CONTATO_V, AGENT_B)}
    ${seedConversa(CONV_REATRIBUIDA, ORG_OWN, CONTATO_R, AGENT_B)}
    ${seedConversa(CONV_D, ORG_ALL, CONTATO_D, AGENT_D)}
    ${seedConversa(CONV_OUTRA, ORG_OUTRA, CONTATO_OUTRA, ESTRANHO)}
    ${seedMensagem(MSG_A, ORG_OWN, CONV_A, CONTATO_A)}
    ${seedMensagem(MSG_B, ORG_OWN, CONV_B, CONTATO_B)}
    ${seedMensagem(MSG_OUTRA, ORG_OUTRA, CONV_OUTRA, CONTATO_OUTRA)}
    -- P participa do atendimento em conjunto da conversa de B.
    insert into public.conversation_participants
        (organization_id, conversation_id, user_id, invited_by, joined_at, left_at)
      values ('${ORG_OWN}', '${CONV_B}', '${AGENT_P}', '${AGENT_B}', now(), null)
      on conflict (conversation_id, user_id) do update set left_at = null;
    -- Linhas de atribuição semeadas pelo dono do banco (o login só tem SELECT na tabela).
    delete from public.conversation_assignment_events
     where conversation_id in ('${CONV_VELHA}', '${CONV_REATRIBUIDA}');
    insert into public.conversation_assignment_events
        (organization_id, conversation_id, from_user_id, to_user_id, changed_by, reason, created_at)
      values
        ('${ORG_OWN}', '${CONV_VELHA}', '${AGENT_A}', '${AGENT_B}', '${AGENT_A}', 'transfer', now() - interval '10 minutes'),
        ('${ORG_OWN}', '${CONV_REATRIBUIDA}', '${AGENT_A}', '${AGENT_P}', '${AGENT_A}', 'transfer', now() - interval '30 seconds'),
        ('${ORG_OWN}', '${CONV_REATRIBUIDA}', '${AGENT_P}', '${AGENT_B}', '${GERENTE}', 'transfer', now() - interval '10 seconds');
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

/** As linhas `ERROR:`/`HINT:` do psql, sem o prefixo de posição: o que quem chama recebe. */
function respostaDoBanco(erro: string | null): string {
  return (erro ?? "")
    .split("\n")
    .map((l) => l.replace(/^.*?(ERROR|HINT|DETAIL):/u, "$1:"))
    .filter((l) => /^(ERROR|HINT|DETAIL):/u.test(l))
    .join("\n");
}

function emite(evento: string, kind: string, id: string | null, payload = "{}", org = ORG_OWN): string {
  return `select 'EMITIU:' || public.emit_event('${evento}', '${kind}', ${id ? `'${id}'::uuid` : "null"},
     '${payload}'::jsonb, '{}'::jsonb, '${org}'::uuid);`;
}

describe("1076 — empresa em modo own: conversation.* só para conversa que o agent enxerga", () => {
  it("agent A emite conversation.claimed para a conversa de B — 42501", () => {
    const erro = erroDe(() => comoLogin(AGENT_A, emite("conversation.claimed", "conversation", CONV_B)));
    expect(erro, "agent emitiu evento para conversa que não enxerga").not.toBeNull();
    expect(erro).toContain("conversation_event_not_visible");
  });

  it("CONTROLE: agent A emite para a própria conversa", () => {
    expect(comoLogin(AGENT_A, emite("conversation.claimed", "conversation", CONV_A))).toContain("EMITIU:");
  });

  it("CONTROLE: o gerente emite para qualquer conversa da empresa", () => {
    expect(comoLogin(GERENTE, emite("conversation.claimed", "conversation", CONV_B))).toContain("EMITIU:");
  });

  it("CONTROLE: o participante ativo emite para a conversa em que participa", () => {
    expect(comoLogin(AGENT_P, emite("conversation.claimed", "conversation", CONV_B))).toContain("EMITIU:");
    expect(
      comoLogin(AGENT_P, emite("message.sent", "message", MSG_B, `{"conversation_id":"${CONV_B}"}`)),
    ).toContain("EMITIU:");
  });

  it("o kind não tira o entity_id da conferência; payload.conversation_id também conta", () => {
    expect(erroDe(() => comoLogin(AGENT_A, emite("conversation.closed", "contact", CONV_B)))).toContain(
      "conversation_event_not_visible",
    );
    expect(
      erroDe(() =>
        comoLogin(AGENT_A, emite("conversation.closed", "conversation", CONV_A, `{"conversation_id":"${CONV_B}"}`)),
      ),
    ).toContain("conversation_event_not_visible");
  });

  it("ai.handoff_resolved para a conversa de B — 42501; para a própria passa", () => {
    expect(
      erroDe(() =>
        comoLogin(AGENT_A, emite("ai.handoff_resolved", "conversation", CONV_B, `{"conversation_id":"${CONV_B}"}`)),
      ),
    ).toContain("conversation_event_not_visible");
    expect(
      comoLogin(AGENT_A, emite("ai.handoff_resolved", "conversation", CONV_A, `{"conversation_id":"${CONV_A}"}`)),
    ).toContain("EMITIU:");
  });

  it("conversation.* sem conversa identificável — 42501", () => {
    expect(erroDe(() => comoLogin(AGENT_A, emite("conversation.closed", "conversation", null)))).toContain(
      "conversation_event_not_visible",
    );
  });

  it("conversa de OUTRA empresa e conversa inexistente recebem a MESMA resposta", () => {
    const outra = erroDe(() => comoLogin(GERENTE, emite("conversation.closed", "conversation", CONV_OUTRA)));
    const inexistente = erroDe(() =>
      comoLogin(GERENTE, emite("conversation.closed", "conversation", CONV_INEXISTENTE)),
    );
    expect(outra).toContain("conversation_event_not_visible");
    expect(respostaDoBanco(outra)).toBe(respostaDoBanco(inexistente));
  });

  it("conversa de OUTRA empresa, apontando a organização dela — recusado", () => {
    expect(
      erroDe(() => comoLogin(AGENT_A, emite("conversation.closed", "conversation", CONV_OUTRA, "{}", ORG_OUTRA))),
    ).not.toBeNull();
  });
});

describe("1076 — payload.contact_id fora de contact.* é o contato da conversa conferida", () => {
  it("ai.handoff_resolved com a conversa própria e o contato do cliente de B — 42501", () => {
    // O consumidor retomava o follow-up pausado do contato do payload: a conversa de A com o
    // contato de B reativaria o follow-up do cliente que está com o colega.
    const erro = erroDe(() =>
      comoLogin(
        AGENT_A,
        emite(
          "ai.handoff_resolved",
          "conversation",
          CONV_A,
          `{"conversation_id":"${CONV_A}","contact_id":"${CONTATO_B}"}`,
        ),
      ),
    );
    expect(erro, "emitiu handoff resolvido com o contato de outra conversa").not.toBeNull();
    expect(erro).toContain("conversation_event_not_visible");
  });

  it("CONTROLE: ai.handoff_resolved com o contato da própria conversa (a forma do emissor real) passa", () => {
    expect(
      comoLogin(
        AGENT_A,
        emite(
          "ai.handoff_resolved",
          "conversation",
          CONV_A,
          `{"conversation_id":"${CONV_A}","contact_id":"${CONTATO_A}"}`,
        ),
      ),
    ).toContain("EMITIU:");
  });

  it("message.sent com a mensagem própria e o contato de B no payload — 42501", () => {
    expect(
      erroDe(() =>
        comoLogin(AGENT_A, emite("message.sent", "message", MSG_A, `{"contact_id":"${CONTATO_B}"}`)),
      ),
    ).toContain("conversation_event_not_visible");
  });
});

describe("1076 — message.* confere a mensagem e a conversa dela", () => {
  it("agent A emite message.sent para a mensagem da conversa de B — 42501", () => {
    expect(erroDe(() => comoLogin(AGENT_A, emite("message.sent", "message", MSG_B)))).toContain(
      "conversation_event_not_visible",
    );
  });

  it("CONTROLE: a ordem real da rota de mensagens (mensagem própria + payload.conversation_id) passa", () => {
    expect(
      comoLogin(AGENT_A, emite("message.sent", "message", MSG_A, `{"status":"sent","conversation_id":"${CONV_A}"}`)),
    ).toContain("EMITIU:");
  });

  it("mensagem própria com payload.conversation_id da conversa de B — 42501", () => {
    expect(
      erroDe(() => comoLogin(AGENT_A, emite("message.sent", "message", MSG_A, `{"conversation_id":"${CONV_B}"}`))),
    ).toContain("conversation_event_not_visible");
  });

  it("mensagem de outra empresa e mensagem inexistente recebem a MESMA resposta", () => {
    const outra = erroDe(() => comoLogin(GERENTE, emite("message.sent", "message", MSG_OUTRA)));
    const inexistente = erroDe(() => comoLogin(GERENTE, emite("message.sent", "message", CONV_INEXISTENTE)));
    expect(outra).toContain("conversation_event_not_visible");
    expect(respostaDoBanco(outra)).toBe(respostaDoBanco(inexistente));
  });

  it("message.* sem mensagem identificável — 42501", () => {
    expect(erroDe(() => comoLogin(AGENT_A, emite("message.sent", "message", null)))).toContain(
      "conversation_event_not_visible",
    );
  });
});

describe("1076 — contact.* exige contato da organização", () => {
  it("CONTROLE: contato da organização passa (visível à organização inteira)", () => {
    expect(comoLogin(AGENT_A, emite("contact.updated", "contact", CONTATO_B, '{"fields":["name"]}'))).toContain(
      "EMITIU:",
    );
  });

  it("contato de outra empresa e inexistente recebem a MESMA resposta", () => {
    const outra = erroDe(() => comoLogin(AGENT_A, emite("contact.updated", "contact", CONTATO_OUTRA)));
    const inexistente = erroDe(() => comoLogin(AGENT_A, emite("contact.updated", "contact", CONTATO_INEXISTENTE)));
    expect(outra).toContain("conversation_event_not_visible");
    expect(respostaDoBanco(outra)).toBe(respostaDoBanco(inexistente));
  });

  it("payload.contact_id de outra empresa — 42501", () => {
    expect(
      erroDe(() =>
        comoLogin(AGENT_A, emite("contact.updated", "contact", CONTATO_A, `{"contact_id":"${CONTATO_OUTRA}"}`)),
      ),
    ).toContain("conversation_event_not_visible");
  });

  it("contact.* sem contato identificável — 42501", () => {
    expect(erroDe(() => comoLogin(AGENT_A, emite("contact.created", "contact", null)))).toContain(
      "conversation_event_not_visible",
    );
  });

  it("CONTROLE: contact.deleted depois de apagar (ordem real da rota) passa", () => {
    const saida = comoLogin(
      AGENT_A,
      `delete from public.contacts where id = '${CONTATO_INEXISTENTE}';
       ${emite("contact.deleted", "contact", CONTATO_INEXISTENTE)}`,
    );
    expect(saida).toContain("EMITIU:");
  });
});

describe("1076 — a transferência legítima continua emitindo", () => {
  it("CONTROLE: ordem real da rota — A transfere a própria conversa para B pela sessão e depois emite", () => {
    const saida = comoLogin(
      AGENT_A,
      `select 'TRANSFERIU:' || count(*) from public.fn_conversation_assign(
         '${ORG_OWN}'::uuid, '${CONV_T}'::uuid, '${AGENT_B}'::uuid, 'transfer', null, false);
       -- A já não enxerga a conversa: a régua comum recusaria.
       select 'VE:' || public.fn_can_view_conversation('${ORG_OWN}'::uuid, '${AGENT_B}'::uuid);
       ${emite(
         "conversation.transferred",
         "conversation",
         CONV_T,
         `{"assigned_to_user_id":"${AGENT_B}","transferred_by":"${AGENT_A}"}`,
       )}`,
    );
    expect(saida).toContain("TRANSFERIU:1");
    expect(saida).toContain("VE:f");
    expect(saida).toContain("EMITIU:");
  });

  it("depois de transferir, outro tipo para a mesma conversa — 42501 (a exceção é só do transferred)", () => {
    const erro = erroDe(() =>
      comoLogin(
        AGENT_A,
        `select count(*) from public.fn_conversation_assign(
           '${ORG_OWN}'::uuid, '${CONV_T}'::uuid, '${AGENT_B}'::uuid, 'transfer', null, false);
         ${emite("conversation.closed", "conversation", CONV_T)}`,
      ),
    );
    expect(erro).toContain("conversation_event_not_visible");
  });

  it("transferência com destino forjado no payload — 42501", () => {
    const erro = erroDe(() =>
      comoLogin(
        AGENT_A,
        `select count(*) from public.fn_conversation_assign(
           '${ORG_OWN}'::uuid, '${CONV_T}'::uuid, '${AGENT_B}'::uuid, 'transfer', null, false);
         ${emite("conversation.transferred", "conversation", CONV_T, `{"assigned_to_user_id":"${AGENT_P}"}`)}`,
      ),
    );
    expect(erro).toContain("conversation_event_not_visible");
  });

  it("conversation.transferred para conversa de B que A nunca transferiu — 42501", () => {
    expect(
      erroDe(() =>
        comoLogin(
          AGENT_A,
          emite("conversation.transferred", "conversation", CONV_B, `{"assigned_to_user_id":"${AGENT_B}"}`),
        ),
      ),
    ).toContain("conversation_event_not_visible");
  });

  it("linha de atribuição de A envelhecida (10 min) — 42501", () => {
    expect(
      erroDe(() =>
        comoLogin(
          AGENT_A,
          emite("conversation.transferred", "conversation", CONV_VELHA, `{"assigned_to_user_id":"${AGENT_B}"}`),
        ),
      ),
    ).toContain("conversation_event_not_visible");
  });

  it("A transferiu, mas o gerente reatribuiu depois — 42501", () => {
    expect(
      erroDe(() =>
        comoLogin(
          AGENT_A,
          emite("conversation.transferred", "conversation", CONV_REATRIBUIDA, `{"assigned_to_user_id":"${AGENT_P}"}`),
        ),
      ),
    ).toContain("conversation_event_not_visible");
  });
});

describe("1076 — tipos reservados ao servidor", () => {
  for (const tipo of [
    "ai_agent.dispatch_requested",
    "ai.handoff_triggered",
    "media.persist_requested",
    "media.derive_requested",
  ]) {
    it(`${tipo} pedido por login — 42501, mesmo para a própria mensagem/conversa`, () => {
      const kind = tipo === "ai.handoff_triggered" ? "conversation" : "message";
      const id = kind === "conversation" ? CONV_A : MSG_A;
      expect(erroDe(() => comoLogin(AGENT_A, emite(tipo, kind, id)))).toContain("reserved_message_received");
    });
  }

  it("CONTROLE: o service_role emite os reservados e conversation.* de qualquer conversa", () => {
    const saida = sql(`
      begin;
      set local role service_role;
      ${emite("ai_agent.dispatch_requested", "message", MSG_B)}
      ${emite("conversation.transferred", "conversation", CONV_B)}
      ${emite("contact.updated", "contact", CONTATO_B)}
      rollback;`);
    expect(saida.match(/EMITIU:/gu)?.length).toBe(3);
  });
});

describe("1076 — gatilho não é calado", () => {
  it("CONTROLE: emissão nascida de gatilho, na sessão de A, para a conversa de B passa", () => {
    // Gatilho de sonda criado e desfeito na mesma transação: prova a isenção de
    // `pg_trigger_depth() > 0` sem depender das regras de nenhum gatilho de produto.
    const saida = sql(`
      begin;
      create table public.sonda_gatilho_1076 (id int);
      create function public.fn_sonda_gatilho_1076() returns trigger language plpgsql as $f$
      begin
        perform public.emit_event('conversation.closed', 'conversation', '${CONV_B}'::uuid,
          '{}'::jsonb, '{}'::jsonb, '${ORG_OWN}'::uuid);
        return new;
      end $f$;
      create trigger trg_sonda_gatilho_1076 after insert on public.sonda_gatilho_1076
        for each row execute function public.fn_sonda_gatilho_1076();
      grant insert on public.sonda_gatilho_1076 to authenticated;
      set local role authenticated;
      select set_config('request.jwt.claims', '{"sub":"${AGENT_A}"}', true) is not null;
      insert into public.sonda_gatilho_1076 values (1);
      reset role;
      select 'EVENTOS:' || count(*) from public.event_log
       where organization_id = '${ORG_OWN}' and event_type = 'conversation.closed' and entity_id = '${CONV_B}';
      rollback;`);
    expect(saida).toMatch(/EVENTOS:[1-9]/u);
  });
});

describe("1076 — empresa de visão ampla: o agent emite como antes", () => {
  it("agent C emite conversation.claimed para a conversa de D", () => {
    expect(comoLogin(AGENT_C, emite("conversation.claimed", "conversation", CONV_D, "{}", ORG_ALL))).toContain(
      "EMITIU:",
    );
  });
});
