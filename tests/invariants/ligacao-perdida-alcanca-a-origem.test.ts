import { beforeAll, describe, expect, it } from "vitest";

import { GOV_AGENT_A, GOV_ORG, lastLine, seedGov, sql } from "./gov-helpers";
import { motivoDoErro } from "./psql-transporte";

/**
 * 1066 — `voice_call.missed` alcança a origem do atendimento.
 *
 * O worker de voz SIP publica a ligação recebida que ninguém atendeu pelo
 * `emit_event` (chave de serviço, sem sessão, `entity_kind='contact'`, SEM
 * `service_origin`). Sem o par `(voice_call.missed, contact)` em
 * `fn_service_event_contact`, o evento nasce sem carimbo e
 * `fn_service_event_origin` o recusa — a ação de WhatsApp da regra nunca envia.
 *
 * Lados opostos: o par de contato que já funcionava continua; a ligação com
 * número desconhecido (sem contato) segue sem carimbo; contato de outra
 * organização não é resolvido; e o tipo fica reservado ao servidor (login
 * recebe 42501), com controle do mesmo login.
 */

// Namespace próprio (dddddddd-): nenhum contato/conversa do seed é mexido.
const CONTATO = "dddddddd-3333-4000-8000-000000000066";
const CONVERSA = "dddddddd-4444-4000-8000-000000000066";
const ORG_B = "dddddddd-0000-4000-8000-0000000000b6";
const CONTATO_B = "dddddddd-3333-4000-8000-0000000000b6";

beforeAll(() => {
  seedGov();
  sql(`
    insert into public.contacts (id, organization_id, display_name)
      values ('${CONTATO}', '${GOV_ORG}', 'Ligou e ninguém atendeu')
      on conflict do nothing;
    insert into public.conversations (id, organization_id, contact_id, channel_session_id, status)
      select '${CONVERSA}', '${GOV_ORG}', '${CONTATO}', s.id, 'open'
        from public.channel_sessions s
       where s.organization_id = '${GOV_ORG}' and s.archived_at is null
       order by s.created_at limit 1
      on conflict do nothing;
    insert into public.organizations (id, slug, legal_name, display_name)
      values ('${ORG_B}', 'ligacao-perdida-1066-b', 'Org B 1066', 'Org B 1066')
      on conflict do nothing;
    insert into public.contacts (id, organization_id, display_name)
      values ('${CONTATO_B}', '${ORG_B}', 'Contato da vizinha 1066')
      on conflict do nothing;
  `);
});

/** `emit_event` como o worker chama: chave de serviço, sem origem injetada. */
function emitir(id: string | null, org: string): string {
  const entidade = id ? `'${id}'::uuid` : "null::uuid";
  return lastLine(
    sql(
      `select public.emit_event('voice_call.missed','contact',${entidade},'{"call_id":"c-1066","end_reason":"timeout"}'::jsonb,'{}'::jsonb,'${org}'::uuid);`,
    ),
  );
}

function carimboDe(eventoId: string): Record<string, unknown> {
  const bruto = lastLine(
    sql(`select coalesce(payload->'service_origin','{}'::jsonb)::text from public.event_log where id = '${eventoId}';`),
  );
  return JSON.parse(bruto) as Record<string, unknown>;
}

function par(tipo: string, kind: string, id: string, org = GOV_ORG): { suportado: boolean; contact_id: string | null } {
  return JSON.parse(
    lastLine(
      sql(`select row_to_json(t) from (select suportado, contact_id from public.fn_service_event_contact(
         '${org}'::uuid, '${tipo}', '${kind}', '${id}'::uuid)) t;`),
    ),
  ) as { suportado: boolean; contact_id: string | null };
}

describe("1066 — voice_call.missed alcança a origem", () => {
  it("emitido sem origem (como o worker de voz), o servidor carimba e a fronteira resolve a conversa", () => {
    expect(par("voice_call.missed", "contact", CONTATO), "o par novo não foi reconhecido").toEqual({
      suportado: true,
      contact_id: CONTATO,
    });

    const eventoId = emitir(CONTATO, GOV_ORG);
    const carimbo = carimboDe(eventoId);
    expect(carimbo.kind, "o emit_event não carimbou o par novo").toBe("command");
    const observed = carimbo.observed as Record<string, unknown> | undefined;
    expect(observed?.organization_id).toBe(GOV_ORG);
    expect(observed?.contact_id).toBe(CONTATO);

    const fronteira = JSON.parse(
      lastLine(
        sql(`select public.fn_service_event_origin('${GOV_ORG}'::uuid,'${eventoId}'::uuid,'${CONTATO}'::uuid,null);`),
      ),
    ) as { conversation_id?: string };
    expect(fronteira.conversation_id).toBe(CONVERSA);
  });

  it("LADO OPOSTO: os pares de contato que já funcionavam continuam, e outra entidade não resolve", () => {
    expect(par("contact.birthday", "contact", CONTATO).suportado).toBe(true);
    expect(par("contact.phone_added", "contact", CONTATO).suportado).toBe(true);
    expect(par("lead.stage_stale", "crm_lead", CONTATO).suportado).toBe(true);
    // O par é `(voice_call.missed, contact)`; com outra entidade segue recusado.
    expect(par("voice_call.missed", "crm_lead", CONTATO).suportado).toBe(false);
  });

  it("LADO OPOSTO: ligação de número desconhecido (sem contato) segue sem carimbo", () => {
    const eventoId = emitir(null, GOV_ORG);
    expect(carimboDe(eventoId), "evento sem contato ganhou carimbo").toEqual({});
  });

  it("LADO OPOSTO: contato de outra organização não é resolvido nem carimbado", () => {
    expect(par("voice_call.missed", "contact", CONTATO_B, GOV_ORG)).toEqual({
      suportado: true,
      contact_id: null,
    });
    const cruzado = emitir(CONTATO_B, GOV_ORG);
    expect(carimboDe(cruzado), "carimbou contato de outra organização").toEqual({});
  });
});

// Fork: o `emit_event` exige agent ou acima (D-129); reserva e controle usam o MESMO agent.
describe("1066 — voice_call.missed é do servidor", () => {
  it("um login (agent) NÃO emite voice_call.missed — 42501 reserved_message_received", () => {
    let erro: string | null = null;
    try {
      sql(`
        begin;
        set local role authenticated;
        select set_config('request.jwt.claims', '{"sub":"${GOV_AGENT_A}"}', true) is not null;
        select public.emit_event('voice_call.missed', 'contact', '${CONTATO}'::uuid,
          '{}'::jsonb, '{}'::jsonb, '${GOV_ORG}'::uuid);
        rollback;`);
    } catch (err) {
      erro = motivoDoErro(err);
    }
    expect(erro, "um login emitiu voice_call.missed SEM erro").not.toBeNull();
    expect(erro).toContain("reserved_message_received");
  });

  it("CONTROLE: o MESMO login (agent) emite um tipo não reservado", () => {
    const saida = sql(`
      begin;
      set local role authenticated;
      select set_config('request.jwt.claims', '{"sub":"${GOV_AGENT_A}"}', true) is not null;
      select 'EMITIU:' || public.emit_event('contact.tag_added', 'contact', '${CONTATO}'::uuid,
        '{}'::jsonb, '{}'::jsonb, '${GOV_ORG}'::uuid);
      rollback;`);
    expect(saida).toContain("EMITIU:");
  });
});
