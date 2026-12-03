import { beforeAll, describe, expect, it } from "vitest";

import { sql } from "./gov-helpers";
import { motivoDoErro } from "./psql-transporte";

/**
 * "Devolver ao automático" numa empresa "só os meus" (`visibility_mode = 'own'`), no banco de
 * verdade e na ordem de `devolverAtendimentoAoAgente` (lib/escalacao/retomada.ts).
 *
 * O defeito: tudo pela sessão. O release (`fn_conversation_assign`, definer) solta o dono da
 * própria conversa e volta com a linha; a conversa sem dono sai da visão do `agent` (régua de
 * `conversations_select` e da policy restritiva de UPDATE), e os passos seguintes param: o UPDATE
 * que devolve à IA volta 0 linhas; `fn_passagem_devolvida` (1078) e `emit_event
 * ai.handoff_resolved` (1076) recusam com 42501.
 *
 * O conserto não abre régua nenhuma: a sessão autoriza (o release com recibo) e o client de
 * serviço faz o resto, com `organization_id` explícito. Aqui se prova que esse caminho fecha no
 * banco — e o controle de que a sessão sozinha não fecharia.
 *
 * Namespace próprio (eeeeeeee-…-1080): o seed compartilhado não é tocado.
 */

const ORG = "eeeeeeee-0000-4000-8000-000000001080";
const AGENT = "eeeeeeee-1111-4000-8000-000000001080";
const SESSAO = "eeeeeeee-2222-4000-8000-000000001080";
const CONTATO = "eeeeeeee-3333-4000-8000-000000001080";
const CONV = "eeeeeeee-4444-4000-8000-000000001080";

beforeAll(() => {
  sql(`
    insert into auth.users (id, email) values ('${AGENT}', 'inv-devolver-own@invariant.test')
      on conflict do nothing;
    insert into public.organizations (id, slug, legal_name, display_name, settings)
      values ('${ORG}', 'inv-devolver-own', 'inv-devolver-own', 'inv-devolver-own',
              '{"visibility_mode":"own"}'::jsonb)
      on conflict do nothing;
    insert into public.user_organizations (user_id, organization_id, role, accepted_at)
      values ('${AGENT}', '${ORG}', 'agent', now()) on conflict do nothing;
    do $seed$ begin
      insert into public.channel_sessions (id, organization_id, waha_session_name, webhook_secret_encrypted)
        values ('${SESSAO}', '${ORG}', 'inv-devolver-own', '\\x00'::bytea);
    exception when unique_violation then null; end $seed$;
    insert into public.contacts (id, organization_id, display_name)
      values ('${CONTATO}', '${ORG}', 'Contato devolver own') on conflict do nothing;
    insert into public.conversations
        (id, organization_id, contact_id, channel_session_id, status, assigned_to_user_id)
      values ('${CONV}', '${ORG}', '${CONTATO}', '${SESSAO}', 'open', '${AGENT}')
      on conflict (id) do update set assigned_to_user_id = excluded.assigned_to_user_id;
    delete from public.passagens_de_atendimento where conversation_id = '${CONV}';
    insert into public.passagens_de_atendimento
        (organization_id, contact_id, conversation_id, motor, origem, motivo_codigo, body)
      values ('${ORG}', '${CONTATO}', '${CONV}', 'engine', 'pedido_explicito', 'requested_human',
              'sonda devolver own');
  `);
});

const comoAgente = `
  set local role authenticated;
  select set_config('request.jwt.claims', '{"sub":"${AGENT}"}', true) is not null;`;

const comoServico = `
  reset role;
  select set_config('request.jwt.claims', '{}', true) is not null;
  set local role service_role;`;

const soltar = `
  select 'SOLTOU:' || count(*) from public.fn_conversation_assign(
    '${ORG}'::uuid, '${CONV}'::uuid, null::uuid, 'release', '${AGENT}'::uuid, true);`;

const devolverAIA = `
  with devolvida as (
    update public.conversations set assignee_kind = 'ai', bot_silenced_until = null
     where id = '${CONV}' and organization_id = '${ORG}' and assigned_to_user_id is null
    returning id)
  select 'DEVOLVEU:' || count(*) from devolvida;`;

const fecharPassagem = `select 'FECHOU:' || public.fn_passagem_devolvida('${ORG}'::uuid, '${CONV}'::uuid);`;

const emitir = `
  select 'EMITIU:' || (public.emit_event('ai.handoff_resolved', 'conversation', '${CONV}'::uuid,
    '{"conversation_id":"${CONV}"}'::jsonb, '{}'::jsonb, '${ORG}'::uuid) is not null);`;

function erroDe(fn: () => unknown): string | null {
  try {
    fn();
    return null;
  } catch (err) {
    return motivoDoErro(err);
  }
}

describe("devolver ao automático em empresa 'só os meus'", () => {
  it("DEFEITO (controle): só pela sessão, o agent solta a própria conversa e o UPDATE volta 0 linhas", () => {
    const saida = sql(`begin; ${comoAgente} ${soltar} ${devolverAIA} rollback;`);
    expect(saida).toContain("SOLTOU:1");
    expect(saida).toContain("DEVOLVEU:0");
  });

  it("DEFEITO (controle): depois de soltar, a sessão não fecha a passagem nem emite o evento (42501)", () => {
    expect(erroDe(() => sql(`begin; ${comoAgente} ${soltar} ${fecharPassagem} rollback;`))).toContain(
      "conversation_not_visible",
    );
    expect(erroDe(() => sql(`begin; ${comoAgente} ${soltar} ${emitir} rollback;`))).toContain(
      "conversation_event_not_visible",
    );
  });

  it("CONSERTO: release pela sessão e o resto pelo serviço — devolvida, passagem fechada, evento emitido", () => {
    const saida = sql(`begin; ${comoAgente} ${soltar} ${comoServico} ${devolverAIA} ${fecharPassagem} ${emitir}
      select 'EVENTOS:' || count(*) from public.event_log
       where organization_id = '${ORG}' and event_type = 'ai.handoff_resolved' and entity_id = '${CONV}';
      rollback;`);
    expect(saida).toContain("SOLTOU:1");
    expect(saida).toContain("DEVOLVEU:1");
    expect(saida).toContain("FECHOU:1");
    expect(saida).toContain("EMITIU:true");
    expect(saida).toContain("EVENTOS:1");
  });
});
