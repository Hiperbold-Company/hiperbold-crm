import { beforeAll, describe, expect, it } from "vitest";

import { GOV_ORG, seedGov, sql } from "./gov-helpers";
import { motivoDoErro } from "./psql-transporte";

/**
 * 1077 — o aviso na Central quando a IA propõe TROCAR o e-mail da ficha.
 *
 * O CHECK de `agent_inbox_items.kind` aceita `troca_de_email_proposta`, e o índice único parcial
 * `agent_inbox_troca_de_email_aberto_unico` recusa o segundo item NÃO RESOLVIDO do mesmo contato
 * (o gravador, `lib/contacts/aviso-de-troca-de-email.ts`, trata o 23505 como "já existe"). Resolvido
 * o item, a próxima troca abre o seu.
 *
 * Sabotagem: tirar o valor do bloco único do baseline → "o CHECK aceita" cai; tirar o índice →
 * "segundo item aberto" grava; tirar `status <> 'resolved'` do predicado → o CONTROLE de depois de
 * resolvido cai.
 */

// Namespace próprio (dddddddd-…-1077): nada do seed é mexido.
const CONTATO = "dddddddd-3333-4000-8000-000000001077";
const OUTRO_CONTATO = "dddddddd-4444-4000-8000-000000001077";

beforeAll(() => {
  seedGov();
  sql(`
    insert into public.contacts (id, organization_id, display_name)
      values ('${CONTATO}', '${GOV_ORG}', 'Troca de e-mail 1077'),
             ('${OUTRO_CONTATO}', '${GOV_ORG}', 'Outra troca de e-mail 1077')
      on conflict do nothing;
  `);
});

function erroDe(fn: () => unknown): string | null {
  try {
    fn();
    return null;
  } catch (err) {
    return motivoDoErro(err);
  }
}

function inserirItem(contato: string): string {
  return sql(`
    insert into public.agent_inbox_items (organization_id, kind, severity, title, ref_kind, ref_id, status)
    values ('${GOV_ORG}', 'troca_de_email_proposta', 'info', 'Troca de e-mail proposta pela IA',
            'contact', '${contato}', 'open')
    returning 'GRAVOU:' || id;`);
}

describe("1077 — aviso de troca de e-mail na Central", () => {
  it("o CHECK aceita o kind novo", () => {
    expect(inserirItem(CONTATO)).toContain("GRAVOU:");
  });

  it("o mesmo contato não ganha segundo item enquanto o primeiro não foi resolvido — 23505", () => {
    const erro = erroDe(() => inserirItem(CONTATO));
    expect(erro).toMatch(/agent_inbox_troca_de_email_aberto_unico|duplicate key/u);
    sql(`update public.agent_inbox_items set status = 'ack'
          where organization_id = '${GOV_ORG}' and kind = 'troca_de_email_proposta' and ref_id = '${CONTATO}';`);
    expect(erroDe(() => inserirItem(CONTATO))).toMatch(/agent_inbox_troca_de_email_aberto_unico|duplicate key/u);
  });

  it("CONTROLE: outro contato abre o seu item", () => {
    expect(inserirItem(OUTRO_CONTATO)).toContain("GRAVOU:");
  });

  it("CONTROLE: resolvido o item, a próxima troca do mesmo contato abre outro", () => {
    sql(`update public.agent_inbox_items set status = 'resolved', resolved_at = now()
          where organization_id = '${GOV_ORG}' and kind = 'troca_de_email_proposta' and ref_id = '${CONTATO}';`);
    expect(inserirItem(CONTATO)).toContain("GRAVOU:");
  });

  it("CONTROLE: o CHECK continua fechado para kind inventado", () => {
    const erro = erroDe(() =>
      sql(`insert into public.agent_inbox_items (organization_id, kind, title)
           values ('${GOV_ORG}', 'kind_que_nao_existe', 'x');`),
    );
    expect(erro).toMatch(/agent_inbox_items_kind_check|check constraint/u);
  });
});
