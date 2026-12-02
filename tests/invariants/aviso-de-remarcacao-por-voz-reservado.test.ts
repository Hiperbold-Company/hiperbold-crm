import { beforeAll, describe, expect, it } from "vitest";

import { GOV_ADMIN, GOV_AGENT_A, GOV_MANAGER, GOV_ORG, seedGov, sql } from "./gov-helpers";
import { motivoDoErro } from "./psql-transporte";

/**
 * 1069 — o pedido de aviso de remarcação por voz é do servidor, e o aviso que
 * não sai cabe na Central.
 *
 * `appointment.voice_reschedule_notice_requested` faz o consumidor mandar
 * WhatsApp ao contato. Só a ponte de voz (chave de serviço, sem sessão) o
 * emite; forjado por login, seria um aviso de remarcação em nome de uma
 * ligação que ninguém fez. `fn_log_event` delega ao `emit_event`, então a
 * reserva tem de valer pelos dois caminhos, para todo papel que emite
 * (agent, manager, admin). Controles: o mesmo login emite um tipo não
 * reservado, e o `service_role` emite o tipo reservado.
 *
 * E o kind `aviso_de_remarcacao_nao_entregue`: o CHECK o aceita, e o índice
 * `inbox_appointment_revision_unique` recusa o segundo item da MESMA
 * remarcação (o handler trata o 23505 como "já existe").
 */

const TIPO = "appointment.voice_reschedule_notice_requested";
// Namespace próprio (dddddddd-…-1069): nada do seed é mexido.
const COMPROMISSO = "dddddddd-7777-4000-8000-000000001069";
const CONTATO = "dddddddd-3333-4000-8000-000000001069";

beforeAll(() => {
  seedGov();
  sql(`
    insert into public.contacts (id, organization_id, display_name)
      values ('${CONTATO}', '${GOV_ORG}', 'Remarcado por ligação 1069')
      on conflict do nothing;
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

const PAPEIS = [
  ["agent", GOV_AGENT_A],
  ["manager", GOV_MANAGER],
  ["admin", GOV_ADMIN],
] as const;

describe("1069 — o pedido de aviso de remarcação por voz é do servidor", () => {
  it.each(PAPEIS)("um login %s NÃO emite o tipo pelo emit_event — 42501", (_papel, usuario) => {
    const erro = erroDe(() =>
      comoLogin(
        usuario,
        `select public.emit_event('${TIPO}', 'calendar_appointment', '${COMPROMISSO}'::uuid,
           '{"appointment_id":"${COMPROMISSO}","contact_id":"${CONTATO}"}'::jsonb, '{}'::jsonb, '${GOV_ORG}'::uuid);`,
      ),
    );
    expect(erro, "um login emitiu o pedido de aviso SEM erro").not.toBeNull();
    expect(erro).toContain("reserved_message_received");
  });

  it.each(PAPEIS)("um login %s NÃO emite o tipo pelo fn_log_event — 42501", (_papel, usuario) => {
    const erro = erroDe(() =>
      comoLogin(
        usuario,
        `select public.fn_log_event('${GOV_ORG}'::uuid, '${TIPO}',
           '{"appointment_id":"${COMPROMISSO}","contact_id":"${CONTATO}"}'::jsonb);`,
      ),
    );
    expect(erro, "um login emitiu o pedido de aviso pelo fn_log_event SEM erro").not.toBeNull();
    expect(erro).toContain("reserved_message_received");
  });

  it("CONTROLE: o MESMO login (agent) emite um tipo não reservado", () => {
    const saida = comoLogin(
      GOV_AGENT_A,
      `select 'EMITIU:' || public.emit_event('contact.tag_added', 'contact', '${CONTATO}'::uuid,
         '{}'::jsonb, '{}'::jsonb, '${GOV_ORG}'::uuid);`,
    );
    expect(saida).toContain("EMITIU:");
  });

  it("CONTROLE: o service_role (a ponte de voz, sem sessão) emite o tipo", () => {
    const saida = sql(`
      begin;
      set local role service_role;
      select 'EMITIU:' || public.emit_event('${TIPO}', 'calendar_appointment', '${COMPROMISSO}'::uuid,
        '{"appointment_id":"${COMPROMISSO}","contact_id":"${CONTATO}"}'::jsonb, '{}'::jsonb, '${GOV_ORG}'::uuid);
      rollback;`);
    expect(saida).toContain("EMITIU:");
  });
});

describe("1069 — o aviso que não sai cabe na Central, um por remarcação", () => {
  function inserirItem(revisao: number): string {
    return sql(`
      insert into public.agent_inbox_items
        (organization_id, kind, severity, title, ref_kind, ref_id, appointment_revision, status)
      values ('${GOV_ORG}', 'aviso_de_remarcacao_nao_entregue', 'warn',
              'Compromisso remarcado por ligação e o aviso ao contato não foi entregue',
              'appointment', '${COMPROMISSO}', ${revisao}, 'open')
      returning 'GRAVOU:' || id;`);
  }

  it("o CHECK aceita o kind novo", () => {
    expect(inserirItem(7)).toContain("GRAVOU:");
  });

  it("a MESMA remarcação (revisão) não abre segundo item — 23505", () => {
    const erro = erroDe(() => inserirItem(7));
    expect(erro, "abriu dois itens para a mesma remarcação").not.toBeNull();
    expect(erro).toMatch(/inbox_appointment_revision_unique|duplicate key/u);
  });

  it("CONTROLE: outra remarcação (revisão seguinte) abre o seu item", () => {
    expect(inserirItem(8)).toContain("GRAVOU:");
  });

  it("CONTROLE: o CHECK continua fechado para kind inventado", () => {
    const erro = erroDe(() =>
      sql(`insert into public.agent_inbox_items (organization_id, kind, title)
           values ('${GOV_ORG}', 'kind_que_nao_existe', 'x');`),
    );
    expect(erro).toMatch(/agent_inbox_items_kind_check|check constraint/u);
  });
});
