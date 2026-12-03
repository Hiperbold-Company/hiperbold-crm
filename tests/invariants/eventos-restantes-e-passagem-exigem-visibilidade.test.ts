import { beforeAll, describe, expect, it } from "vitest";

import { sql } from "./gov-helpers";
import { motivoDoErro } from "./psql-transporte";

/**
 * 1078 — os tipos de evento restantes ficam reservados ao servidor, e devolver a passagem ao
 * automático exige ENXERGAR a conversa.
 *
 * Mesmo molde da 1076 (`evento-de-conversa-exige-visibilidade.test.ts`). `emit_event` e
 * `fn_passagem_devolvida` têm grant para `authenticated` e são alcançáveis pela REST:
 *   * seis tipos com consumidor de efeito real (automação de comentário, push, aviso de passagem,
 *     aviso de proposta, régua de cobrança) eram emissíveis por qualquer login `agent`+, com
 *     payload inventado. Nenhum emissor do app os pede por sessão, então eles ficam RESERVADOS;
 *   * numa empresa em modo `own`, um atendente fechava a passagem (e resolvia o aviso da Central)
 *     da conversa de um colega. A régua é a de `conversations_select`.
 *
 * Controles: `service_role` emite os seis; o gerente, o dono da conversa e o participante ativo
 * devolvem a passagem; numa empresa `own_and_unassigned` a conversa sem dono (o estado real
 * depois de soltar e devolver à IA) passa; o gatilho segue não calado para `conversation.*`.
 *
 * Namespace próprio (dddddddd-…-1078) e organizações próprias: o seed compartilhado não é tocado.
 */

const ORG_OWN = "dddddddd-0000-4000-8000-000000001078";
const ORG_PADRAO = "dddddddd-0000-4000-8000-000000002078";
const ORG_OUTRA = "dddddddd-0000-4000-8000-000000003078";

const AGENT_A = "dddddddd-1111-4000-8000-000000001078";
const AGENT_B = "dddddddd-1111-4000-8000-000000002078";
const GERENTE = "dddddddd-1111-4000-8000-000000003078";
const AGENT_C = "dddddddd-1111-4000-8000-000000004078";
const AGENT_D = "dddddddd-1111-4000-8000-000000005078";
const ESTRANHO = "dddddddd-1111-4000-8000-000000006078";
const AGENT_P = "dddddddd-1111-4000-8000-000000007078";

const SESSAO = (org: string) => org.replace("-0000-", "-2222-");

const CONTATO_A = "dddddddd-3333-4000-8000-000000001078";
const CONTATO_B = "dddddddd-3333-4000-8000-000000002078";
const CONTATO_D = "dddddddd-3333-4000-8000-000000003078";
const CONTATO_SEM_DONO = "dddddddd-3333-4000-8000-000000004078";
const CONTATO_OUTRA = "dddddddd-3333-4000-8000-000000005078";
const CONTATO_OWN_SEM_DONO = "dddddddd-3333-4000-8000-000000006078";
const CONTATO_C = "dddddddd-3333-4000-8000-000000007078";
const CONTATO_A_ROTA = "dddddddd-3333-4000-8000-000000008078";

/** Conversa de A e de B (P participa) na empresa `own`; de D e sem dono na `own_and_unassigned`. */
const CONV_A = "dddddddd-4444-4000-8000-000000001078";
const CONV_B = "dddddddd-4444-4000-8000-000000002078";
const CONV_D = "dddddddd-4444-4000-8000-000000003078";
const CONV_SEM_DONO = "dddddddd-4444-4000-8000-000000004078";
const CONV_OUTRA = "dddddddd-4444-4000-8000-000000005078";
const CONV_OWN_SEM_DONO = "dddddddd-4444-4000-8000-000000006078";
/** De C (empresa `own_and_unassigned`) e de A (empresa `own`), para a ordem real da rota de devolução. */
const CONV_C = "dddddddd-4444-4000-8000-000000007078";
const CONV_A_ROTA = "dddddddd-4444-4000-8000-000000008078";
const CONV_INEXISTENTE = "dddddddd-4444-4000-8000-000000009078";

const PROPOSTA_QUALQUER = "dddddddd-6666-4000-8000-000000001078";
const COMENTARIO_QUALQUER = "dddddddd-7777-4000-8000-000000001078";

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

/** Conversa com uma passagem aberta (o episódio que `fn_passagem_devolvida` fecha). */
function seedConversa(conv: string, org: string, contato: string, dono: string | null): string {
  return `
    insert into public.contacts (id, organization_id, display_name)
      values ('${contato}', '${org}', 'Contato 1078') on conflict do nothing;
    insert into public.conversations
        (id, organization_id, contact_id, channel_session_id, status, assigned_to_user_id)
      values ('${conv}', '${org}', '${contato}', '${SESSAO(org)}', 'open', ${dono ? `'${dono}'` : "null"})
      on conflict (id) do update set assigned_to_user_id = excluded.assigned_to_user_id;
    delete from public.passagens_de_atendimento where conversation_id = '${conv}';
    insert into public.passagens_de_atendimento
        (organization_id, contact_id, conversation_id, motor, origem, motivo_codigo, body)
      values ('${org}', '${contato}', '${conv}', 'engine', 'pedido_explicito', 'requested_human',
              'sonda 1078');`;
}

beforeAll(() => {
  const usuarios = [AGENT_A, AGENT_B, GERENTE, AGENT_C, AGENT_D, ESTRANHO, AGENT_P]
    .map(
      (u, i) =>
        `insert into auth.users (id, email) values ('${u}', 'inv-1078-${i}@invariant.test') on conflict do nothing;`,
    )
    .join("\n");
  sql(`
    ${usuarios}
    ${seedOrg(ORG_OWN, "inv-1078-own", "own", [
      [AGENT_A, "agent"],
      [AGENT_B, "agent"],
      [GERENTE, "manager"],
      [AGENT_P, "agent"],
    ])}
    ${seedOrg(ORG_PADRAO, "inv-1078-padrao", "own_and_unassigned", [
      [AGENT_C, "agent"],
      [AGENT_D, "agent"],
    ])}
    ${seedOrg(ORG_OUTRA, "inv-1078-outra", "all", [[ESTRANHO, "agent"]])}
    ${seedConversa(CONV_A, ORG_OWN, CONTATO_A, AGENT_A)}
    ${seedConversa(CONV_B, ORG_OWN, CONTATO_B, AGENT_B)}
    ${seedConversa(CONV_OWN_SEM_DONO, ORG_OWN, CONTATO_OWN_SEM_DONO, null)}
    ${seedConversa(CONV_D, ORG_PADRAO, CONTATO_D, AGENT_D)}
    ${seedConversa(CONV_SEM_DONO, ORG_PADRAO, CONTATO_SEM_DONO, null)}
    ${seedConversa(CONV_OUTRA, ORG_OUTRA, CONTATO_OUTRA, ESTRANHO)}
    ${seedConversa(CONV_C, ORG_PADRAO, CONTATO_C, AGENT_C)}
    ${seedConversa(CONV_A_ROTA, ORG_OWN, CONTATO_A_ROTA, AGENT_A)}
    -- P participa do atendimento em conjunto da conversa de B.
    insert into public.conversation_participants
        (organization_id, conversation_id, user_id, invited_by, joined_at, left_at)
      values ('${ORG_OWN}', '${CONV_B}', '${AGENT_P}', '${AGENT_B}', now(), null)
      on conflict (conversation_id, user_id) do update set left_at = null;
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

function devolve(conv: string, org = ORG_OWN): string {
  return `select 'FECHOU:' || public.fn_passagem_devolvida('${org}'::uuid, '${conv}'::uuid);`;
}

/** Cada tipo na forma do emissor real (kind, id e payload), apontando a própria conversa/contato. */
const RESERVADOS_1078: ReadonlyArray<readonly [string, string, string, string]> = [
  [
    "instagram.comentario_recebido",
    "instagram_comment",
    COMENTARIO_QUALQUER,
    `{"comment_id":"c-1078","media_id":"m-1078","autor_id":"a-1078","texto":"quero o desconto"}`,
  ],
  ["automacao.aviso", "contact", CONTATO_A, `{"to_user_id":"${AGENT_B}","body":"texto forjado"}`],
  [
    "user.mentioned",
    "conversation_note",
    CONV_A,
    `{"conversation_id":"${CONV_A}","to_user_id":"${AGENT_B}","from_user_id":"${AGENT_A}","body_preview":"forjado"}`,
  ],
  ["ai.handoff_aviso_solicitado", "conversation", CONV_A, `{"central_id":"${CONV_A}"}`],
  ["proposal.ready_for_review", "proposal", PROPOSTA_QUALQUER, `{"proposal_id":"${PROPOSTA_QUALQUER}"}`],
  ["cobranca.sinal", "organization", ORG_OWN, `{"provedor":"asaas","evento_id":"e-1078","tipo":"pago"}`],
];

describe("1078 — tipos reservados ao servidor", () => {
  for (const [tipo, kind, id, payload] of RESERVADOS_1078) {
    it(`${tipo} pedido por login — 42501, mesmo apontando o que é dele`, () => {
      const erro = erroDe(() => comoLogin(AGENT_A, emite(tipo, kind, id, payload)));
      expect(erro, `login emitiu ${tipo}`).not.toBeNull();
      expect(erro).toContain("reserved_message_received");
    });
  }

  it("o gerente também não emite: a reserva não é régua de papel", () => {
    const [tipo, kind, id, payload] = RESERVADOS_1078[2]!;
    expect(erroDe(() => comoLogin(GERENTE, emite(tipo, kind, id, payload)))).toContain(
      "reserved_message_received",
    );
  });

  it("CONTROLE: o service_role emite os seis", () => {
    const saida = sql(`
      begin;
      set local role service_role;
      ${RESERVADOS_1078.map(([tipo, kind, id, payload]) => emite(tipo, kind, id, payload)).join("\n")}
      rollback;`);
    expect(saida.match(/EMITIU:/gu)?.length).toBe(RESERVADOS_1078.length);
  });

  it("CONTROLE: a 1076 não mudou — o agent segue emitindo conversation.* da própria conversa", () => {
    expect(comoLogin(AGENT_A, emite("conversation.claimed", "conversation", CONV_A))).toContain("EMITIU:");
    expect(erroDe(() => comoLogin(AGENT_A, emite("conversation.claimed", "conversation", CONV_B)))).toContain(
      "conversation_event_not_visible",
    );
  });
});

describe("1078 — gatilho não é calado", () => {
  it("CONTROLE: emissão nascida de gatilho, na sessão de A, para a conversa de B passa", () => {
    const saida = sql(`
      begin;
      create table public.sonda_gatilho_1078 (id int);
      create function public.fn_sonda_gatilho_1078() returns trigger language plpgsql as $f$
      begin
        perform public.emit_event('conversation.closed', 'conversation', '${CONV_B}'::uuid,
          '{}'::jsonb, '{}'::jsonb, '${ORG_OWN}'::uuid);
        return new;
      end $f$;
      create trigger trg_sonda_gatilho_1078 after insert on public.sonda_gatilho_1078
        for each row execute function public.fn_sonda_gatilho_1078();
      grant insert on public.sonda_gatilho_1078 to authenticated;
      set local role authenticated;
      select set_config('request.jwt.claims', '{"sub":"${AGENT_A}"}', true) is not null;
      insert into public.sonda_gatilho_1078 values (1);
      reset role;
      select 'EVENTOS:' || count(*) from public.event_log
       where organization_id = '${ORG_OWN}' and event_type = 'conversation.closed' and entity_id = '${CONV_B}';
      rollback;`);
    expect(saida).toMatch(/EVENTOS:[1-9]/u);
  });
});

describe("1078 — fn_passagem_devolvida exige enxergar a conversa", () => {
  it("agent A devolve a passagem da conversa de B (empresa `own`) — recusado, e a passagem fica aberta", () => {
    const erro = erroDe(() => comoLogin(AGENT_A, devolve(CONV_B)));
    expect(erro, "atendente fechou a passagem da conversa de um colega").not.toBeNull();
    expect(erro).toContain("conversation_not_visible");
    expect(
      sql(`select 'ABERTAS:' || count(*) from public.passagens_de_atendimento
            where conversation_id = '${CONV_B}' and reconhecido_em is null;`),
    ).toContain("ABERTAS:1");
  });

  it("CONTROLE: agent A devolve a passagem da própria conversa", () => {
    expect(comoLogin(AGENT_A, devolve(CONV_A))).toContain("FECHOU:1");
  });

  it("CONTROLE: o gerente devolve a passagem de qualquer conversa da empresa", () => {
    expect(comoLogin(GERENTE, devolve(CONV_B))).toContain("FECHOU:1");
  });

  it("CONTROLE: o participante ativo devolve a passagem da conversa em que participa", () => {
    expect(comoLogin(AGENT_P, devolve(CONV_B))).toContain("FECHOU:1");
  });

  it("CONTROLE: o service_role (cron de devolução) devolve qualquer uma", () => {
    const saida = sql(`
      begin;
      set local role service_role;
      ${devolve(CONV_B)}
      rollback;`);
    expect(saida).toContain("FECHOU:1");
  });

  it("empresa `own`: conversa sem dono não é do agent — recusado (a régua de conversations_select)", () => {
    expect(erroDe(() => comoLogin(AGENT_A, devolve(CONV_OWN_SEM_DONO)))).toContain("conversation_not_visible");
  });

  it("empresa `own_and_unassigned`: a conversa de um colega recusa; a sem dono (estado depois de soltar) passa", () => {
    expect(erroDe(() => comoLogin(AGENT_C, devolve(CONV_D, ORG_PADRAO)))).toContain("conversation_not_visible");
    expect(comoLogin(AGENT_C, devolve(CONV_SEM_DONO, ORG_PADRAO))).toContain("FECHOU:1");
  });

  it("conversa de OUTRA empresa e conversa inexistente recebem a MESMA resposta", () => {
    const outra = erroDe(() => comoLogin(GERENTE, devolve(CONV_OUTRA)));
    const inexistente = erroDe(() => comoLogin(GERENTE, devolve(CONV_INEXISTENTE)));
    expect(outra).toContain("conversation_not_visible");
    expect(respostaDoBanco(outra)).toBe(respostaDoBanco(inexistente));
  });

  it("a guarda de papel continua antes: quem não é da empresa recebe caller_not_authorized_for_org", () => {
    expect(erroDe(() => comoLogin(ESTRANHO, devolve(CONV_A)))).toContain("caller_not_authorized_for_org");
  });

  // A ordem real de `devolverAtendimentoAoAgente` (lib/escalacao/retomada.ts), pela sessão:
  // (1) soltar com `fn_conversation_assign`, (2) devolver à IA com UPDATE `... where
  // assigned_to_user_id is null returning id`, (3c) `fn_passagem_devolvida`. Em (3c) a conversa
  // já está sem dono.
  function ordemDaRota(conv: string, org: string): string {
    return `
      select 'SOLTOU:' || count(*) from public.fn_conversation_assign(
        '${org}'::uuid, '${conv}'::uuid, null::uuid, 'release', null::uuid, false);
      with devolvida as (
        update public.conversations set assignee_kind = 'ai'
         where id = '${conv}' and organization_id = '${org}' and assigned_to_user_id is null
        returning id)
      select 'DEVOLVEU:' || count(*) from devolvida;`;
  }

  it("CONTROLE: empresa `own_and_unassigned`, na ordem real da rota, o agent fecha a passagem da própria conversa", () => {
    const saida = comoLogin(AGENT_C, `${ordemDaRota(CONV_C, ORG_PADRAO)}\n${devolve(CONV_C, ORG_PADRAO)}`);
    expect(saida).toContain("DEVOLVEU:1");
    expect(saida).toContain("FECHOU:1");
  });

  it("empresa `own`: na ordem real, a rota já para no passo (2) — a recusa em (3c) não tira caminho que existia", () => {
    // Depois de soltar, a conversa sem dono sai da visão do agent em modo `own`
    // (`conversations_select`), e o UPDATE com retorno da rota volta 0 linhas: ela devolve
    // `assignment_conflict` antes de chegar a `fn_passagem_devolvida`.
    const saida = comoLogin(AGENT_A, ordemDaRota(CONV_A_ROTA, ORG_OWN));
    expect(saida).toContain("DEVOLVEU:0");
  });
});
