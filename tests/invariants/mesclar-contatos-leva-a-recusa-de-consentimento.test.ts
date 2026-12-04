/**
 * Migration 1160 (fork Hiperbold): mesclar contatos leva a recusa de consentimento
 * na forma que o produto grava, e a marca `is_personal`.
 *
 * O produto grava a recusa como `{granted_at: null, declined_at}` (lib/contacts/consentimento.ts)
 * e a campanha veta por `consent.marketing.declined_at` (lib/campanhas/elegibilidade.ts). Antes,
 * a fusão só levava `false` e `revoked_at`: A recusava marketing, era mesclado em B, e B voltava a
 * receber campanha. Provado no Postgres real, executando `fn_mesclar_contatos`.
 *
 * Roda via `pnpm test:db tests/invariants/mesclar-contatos-leva-a-recusa-de-consentimento.test.ts`.
 */
import { beforeAll, describe, expect, it } from "vitest";

import { motivoDoErro, sql } from "./psql-transporte";

const ORG = "11600000-0000-4000-8000-00000000000a";
const OUTRA = "11600000-0000-4000-8000-00000000000b";

function id(grupo: number, n: number): string {
  return `1160${String(grupo).padStart(4, "0")}-0000-4000-8000-00000000000${n}`;
}

function mesclar(principal: string, secundarios: string[], org = ORG): string {
  return sql(
    `select public.fn_mesclar_contatos('${org}', '${principal}', array[${secundarios.map((s) => `'${s}'::uuid`).join(",")}]);`,
  );
}

/** O que o produto lê: `consent.marketing.declined_at` (vazio quando não há). */
function recusaDeMarketing(contato: string): string {
  return sql(
    `select coalesce(consent->'marketing'->>'declined_at', '-') from public.contacts where id = '${contato}';`,
  );
}

beforeAll(() => {
  sql(`
    insert into public.organizations (id, slug, legal_name, display_name) values
      ('${ORG}', 'mescla-1160', 'Mescla 1160', 'Mescla 1160'),
      ('${OUTRA}', 'mescla-1160-outra', 'Mescla 1160 Outra', 'Mescla 1160 Outra');
  `);
});

describe("1160: a fusão leva a recusa de consentimento como o produto a grava", () => {
  it("recusa de marketing (declined_at) do secundário vai para o principal sem recusa", () => {
    const [b, a] = [id(1, 1), id(1, 2)];
    sql(`
      insert into public.contacts (id, organization_id, name, consent)
        values ('${b}', '${ORG}', 'Bruno', '{"marketing": {"granted_at": "2026-01-01T00:00:00Z", "source": "form", "version": null}}'::jsonb);
      insert into public.contacts (id, organization_id, name, consent)
        values ('${a}', '${ORG}', 'Bruno A', '{"marketing": {"granted_at": null, "declined_at": "2026-03-01T00:00:00Z", "source": "atendente", "version": null}}'::jsonb);
    `);
    // Controle: antes da fusão, B não tem recusa.
    expect(recusaDeMarketing(b)).toBe("-");

    mesclar(b, [a]);

    expect(recusaDeMarketing(b)).toBe("2026-03-01T00:00:00Z");
    // A recusa não vira concessão: o granted_at do principal não sobrevive junto da recusa herdada.
    expect(
      sql(`select coalesce(consent->'marketing'->>'granted_at', 'nulo') from public.contacts where id = '${b}';`),
    ).toBe("nulo");
  });

  it("is_personal do secundário vai para o principal", () => {
    const [b, a] = [id(2, 1), id(2, 2)];
    sql(`
      insert into public.contacts (id, organization_id, name) values ('${b}', '${ORG}', 'Carla');
      insert into public.contacts (id, organization_id, name, is_personal) values ('${a}', '${ORG}', 'Carla A', true);
    `);
    expect(sql(`select is_personal from public.contacts where id = '${b}';`)).toBe("f");
    mesclar(b, [a]);
    expect(sql(`select is_personal from public.contacts where id = '${b}';`)).toBe("t");
  });

  it("controle: principal com consentimento e secundário sem nada continua com consentimento", () => {
    const [b, a] = [id(3, 1), id(3, 2)];
    sql(`
      insert into public.contacts (id, organization_id, name, consent)
        values ('${b}', '${ORG}', 'Davi', '{"marketing": {"granted_at": "2026-01-01T00:00:00Z", "source": "form", "version": null}}'::jsonb);
      insert into public.contacts (id, organization_id, name) values ('${a}', '${ORG}', 'Davi A');
    `);
    mesclar(b, [a]);
    expect(
      sql(`select (consent->'marketing'->>'granted_at') || '|' || coalesce(consent->'marketing'->>'declined_at', '-')
                  || '|' || is_personal from public.contacts where id = '${b}';`),
    ).toBe("2026-01-01T00:00:00Z|-|false");
  });

  it("concessão do secundário não é herdada por principal sem consent", () => {
    const [b, a] = [id(4, 1), id(4, 2)];
    sql(`
      insert into public.contacts (id, organization_id, name) values ('${b}', '${ORG}', 'Elisa');
      insert into public.contacts (id, organization_id, name, consent)
        values ('${a}', '${ORG}', 'Elisa A', '{"marketing": {"granted_at": "2026-01-01T00:00:00Z"}}'::jsonb);
    `);
    mesclar(b, [a]);
    expect(
      sql(`select coalesce(consent->'marketing'->>'granted_at', 'nulo') from public.contacts where id = '${b}';`),
    ).toBe("nulo");
  });

  it("a recusa do principal (declined_at) não é trocada por um false do secundário", () => {
    const [b, a] = [id(5, 1), id(5, 2)];
    sql(`
      insert into public.contacts (id, organization_id, name, consent)
        values ('${b}', '${ORG}', 'Fabio', '{"marketing": {"granted_at": null, "declined_at": "2026-02-01T00:00:00Z"}}'::jsonb);
      insert into public.contacts (id, organization_id, name, consent)
        values ('${a}', '${ORG}', 'Fabio A', '{"marketing": false}'::jsonb);
    `);
    mesclar(b, [a]);
    expect(recusaDeMarketing(b)).toBe("2026-02-01T00:00:00Z");
  });

  it("três secundários (declined_at, false, revoked_at): a recusa do principal fica, com a data da primeira recusa", () => {
    const [b, a1, a2, a3] = [id(6, 1), id(6, 2), id(6, 3), id(6, 4)];
    sql(`
      insert into public.contacts (id, organization_id, name, consent)
        values ('${b}', '${ORG}', 'Gabi', '{"marketing": {"granted_at": null, "declined_at": "2026-01-10T00:00:00Z"}}'::jsonb);
      insert into public.contacts (id, organization_id, name, consent)
        values ('${a1}', '${ORG}', 'Gabi 1', '{"marketing": false}'::jsonb);
      insert into public.contacts (id, organization_id, name, consent)
        values ('${a2}', '${ORG}', 'Gabi 2', '{"marketing": {"granted_at": null, "declined_at": "2026-04-01T00:00:00Z"}}'::jsonb);
      insert into public.contacts (id, organization_id, name, consent)
        values ('${a3}', '${ORG}', 'Gabi 3', '{"profiling": {"granted_at": "2026-01-01", "revoked_at": "2026-02-01"}}'::jsonb);
    `);
    mesclar(b, [a1, a2, a3]);
    expect(recusaDeMarketing(b)).toBe("2026-01-10T00:00:00Z");
    expect(
      sql(`select consent->'profiling'->>'revoked_at' from public.contacts where id = '${b}';`),
    ).toBe("2026-02-01");
  });

  it("entre secundários, vence a recusa mais antiga; o retorno lista as finalidades alteradas", () => {
    const [b, a1, a2] = [id(8, 1), id(8, 2), id(8, 3)];
    sql(`
      insert into public.contacts (id, organization_id, name) values ('${b}', '${ORG}', 'Igor');
      insert into public.contacts (id, organization_id, name, consent)
        values ('${a1}', '${ORG}', 'Igor 1', '{"marketing": {"granted_at": null, "declined_at": "2026-04-01T00:00:00Z"}}'::jsonb);
      insert into public.contacts (id, organization_id, name, consent)
        values ('${a2}', '${ORG}', 'Igor 2', '{"marketing": {"granted_at": null, "declined_at": "2026-02-01T00:00:00Z"}}'::jsonb);
    `);
    const retorno = JSON.parse(mesclar(b, [a1, a2])) as Record<string, unknown>;
    expect(recusaDeMarketing(b)).toBe("2026-02-01T00:00:00Z");
    expect(retorno.finalidades_de_consentimento_alteradas).toEqual(["marketing"]);
  });

  it("controle do retorno: fusão sem recusa devolve a lista de finalidades vazia", () => {
    const [b, a] = [id(9, 1), id(9, 2)];
    sql(`
      insert into public.contacts (id, organization_id, name) values ('${b}', '${ORG}', 'Joana');
      insert into public.contacts (id, organization_id, name) values ('${a}', '${ORG}', 'Joana A');
    `);
    const retorno = JSON.parse(mesclar(b, [a])) as Record<string, unknown>;
    expect(retorno.finalidades_de_consentimento_alteradas).toEqual([]);
  });

  it("declined_at: false no secundário não é recusa e não apaga a recusa real do principal", () => {
    const [b, a] = [id(10, 1), id(10, 2)];
    sql(`
      insert into public.contacts (id, organization_id, name, consent)
        values ('${b}', '${ORG}', 'Karla', '{"marketing": {"granted_at": null, "declined_at": "2026-03-01T00:00:00Z"}}'::jsonb);
      insert into public.contacts (id, organization_id, name, consent)
        values ('${a}', '${ORG}', 'Karla A', '{"marketing": {"granted_at": "2026-05-01T00:00:00Z", "declined_at": false, "revoked_at": ""}}'::jsonb);
    `);
    const retorno = JSON.parse(mesclar(b, [a])) as Record<string, unknown>;
    expect(recusaDeMarketing(b)).toBe("2026-03-01T00:00:00Z");
    expect(retorno.finalidades_de_consentimento_alteradas).toEqual([]);
  });

  it("entrada herdada com granted_at e revoked_at chega com granted_at nulo", () => {
    const [b, a] = [id(11, 1), id(11, 2)];
    sql(`
      insert into public.contacts (id, organization_id, name) values ('${b}', '${ORG}', 'Lucas');
      insert into public.contacts (id, organization_id, name, consent)
        values ('${a}', '${ORG}', 'Lucas A', '{"profiling": {"granted_at": "2026-01-01T00:00:00Z", "revoked_at": "2026-02-01T00:00:00Z"}}'::jsonb);
    `);
    mesclar(b, [a]);
    expect(
      sql(`select coalesce(consent->'profiling'->>'granted_at', 'nulo') || '|' || (consent->'profiling'->>'revoked_at')
             from public.contacts where id = '${b}';`),
    ).toBe("nulo|2026-02-01T00:00:00Z");
  });

  it("consent do secundário que não é objeto não quebra a fusão", () => {
    const [b, a1, a2] = [id(12, 1), id(12, 2), id(12, 3)];
    sql(`
      insert into public.contacts (id, organization_id, name, consent)
        values ('${b}', '${ORG}', 'Mara', '{"marketing": {"granted_at": "2026-01-01T00:00:00Z"}}'::jsonb);
      insert into public.contacts (id, organization_id, name, consent) values ('${a1}', '${ORG}', 'Mara 1', '"texto"'::jsonb);
      insert into public.contacts (id, organization_id, name, consent) values ('${a2}', '${ORG}', 'Mara 2', '[false]'::jsonb);
    `);
    mesclar(b, [a1, a2]);
    expect(
      sql(`select (consent->'marketing'->>'granted_at') || '|' || (is_merged_into is null) from public.contacts where id = '${b}';`),
    ).toBe("2026-01-01T00:00:00Z|true");
  });

  it("ai_opt_out do secundário vai para o principal", () => {
    const [b, a] = [id(13, 1), id(13, 2)];
    sql(`
      insert into public.contacts (id, organization_id, name) values ('${b}', '${ORG}', 'Nina');
      insert into public.contacts (id, organization_id, name, ai_opt_out) values ('${a}', '${ORG}', 'Nina A', true);
    `);
    expect(sql(`select ai_opt_out from public.contacts where id = '${b}';`)).toBe("f");
    mesclar(b, [a]);
    expect(sql(`select ai_opt_out from public.contacts where id = '${b}';`)).toBe("t");
  });

  it("declined_at true no secundário é recusa e chega ao principal", () => {
    const [b, a] = [id(14, 1), id(14, 2)];
    sql(`
      insert into public.contacts (id, organization_id, name) values ('${b}', '${ORG}', 'Otto');
      insert into public.contacts (id, organization_id, name, consent)
        values ('${a}', '${ORG}', 'Otto A', '{"marketing": {"granted_at": null, "declined_at": true}}'::jsonb);
    `);
    mesclar(b, [a]);
    expect(recusaDeMarketing(b)).toBe("true");
  });

  it("declined_at true no principal não é trocado por marketing: false do secundário", () => {
    const [b, a] = [id(15, 1), id(15, 2)];
    sql(`
      insert into public.contacts (id, organization_id, name, consent)
        values ('${b}', '${ORG}', 'Paula', '{"marketing": {"granted_at": null, "declined_at": true}}'::jsonb);
      insert into public.contacts (id, organization_id, name, consent) values ('${a}', '${ORG}', 'Paula A', '{"marketing": false}'::jsonb);
    `);
    mesclar(b, [a]);
    expect(recusaDeMarketing(b)).toBe("true");
  });

  it("declined_at em epoch numérico conta como recusa", () => {
    const [b, a] = [id(16, 1), id(16, 2)];
    sql(`
      insert into public.contacts (id, organization_id, name, consent)
        values ('${b}', '${ORG}', 'Quim', '{"marketing": {"granted_at": "2026-01-01T00:00:00Z"}}'::jsonb);
      insert into public.contacts (id, organization_id, name, consent)
        values ('${a}', '${ORG}', 'Quim A', '{"marketing": {"granted_at": null, "declined_at": 1767225600000}}'::jsonb);
    `);
    mesclar(b, [a]);
    expect(recusaDeMarketing(b)).toBe("1767225600000");
    expect(
      sql(`select coalesce(consent->'marketing'->>'granted_at', 'nulo') from public.contacts where id = '${b}';`),
    ).toBe("nulo");
  });

  it("secundário que recusou ANTES do principal: fica a data do secundário", () => {
    const [b, a] = [id(17, 1), id(17, 2)];
    sql(`
      insert into public.contacts (id, organization_id, name, consent)
        values ('${b}', '${ORG}', 'Rita', '{"marketing": {"granted_at": null, "declined_at": "2026-06-01T00:00:00Z"}}'::jsonb);
      insert into public.contacts (id, organization_id, name, consent)
        values ('${a}', '${ORG}', 'Rita A', '{"marketing": {"granted_at": null, "declined_at": "2026-02-01T00:00:00Z"}}'::jsonb);
    `);
    mesclar(b, [a]);
    expect(recusaDeMarketing(b)).toBe("2026-02-01T00:00:00Z");
  });

  it("principal só com false ou revoked_at perde para o declined_at do secundário", () => {
    const [b1, a1, b2, a2] = [id(18, 1), id(18, 2), id(18, 3), id(18, 4)];
    sql(`
      insert into public.contacts (id, organization_id, name, consent) values ('${b1}', '${ORG}', 'Saulo', '{"marketing": false}'::jsonb);
      insert into public.contacts (id, organization_id, name, consent)
        values ('${a1}', '${ORG}', 'Saulo A', '{"marketing": {"granted_at": null, "declined_at": "2026-07-01T00:00:00Z"}}'::jsonb);
      insert into public.contacts (id, organization_id, name, consent)
        values ('${b2}', '${ORG}', 'Tania', '{"marketing": {"granted_at": "2025-01-01T00:00:00Z", "revoked_at": "2025-06-01T00:00:00Z"}}'::jsonb);
      insert into public.contacts (id, organization_id, name, consent)
        values ('${a2}', '${ORG}', 'Tania A', '{"marketing": {"granted_at": null, "declined_at": "2026-07-01T00:00:00Z"}}'::jsonb);
    `);
    mesclar(b1, [a1]);
    mesclar(b2, [a2]);
    expect(recusaDeMarketing(b1)).toBe("2026-07-01T00:00:00Z");
    expect(recusaDeMarketing(b2)).toBe("2026-07-01T00:00:00Z");
  });

  it("consent do principal que não é objeto não quebra, e recebe a recusa do secundário", () => {
    const [b, a] = [id(19, 1), id(19, 2)];
    sql(`
      insert into public.contacts (id, organization_id, name, consent) values ('${b}', '${ORG}', 'Ugo', '[true]'::jsonb);
      insert into public.contacts (id, organization_id, name, consent)
        values ('${a}', '${ORG}', 'Ugo A', '{"marketing": {"granted_at": null, "declined_at": "2026-08-01T00:00:00Z"}}'::jsonb);
    `);
    mesclar(b, [a]);
    expect(recusaDeMarketing(b)).toBe("2026-08-01T00:00:00Z");
    expect(sql(`select jsonb_typeof(consent) from public.contacts where id = '${b}';`)).toBe("object");
  });

  it("revoked_at antigo não dá preferência a quem tem declined_at mais novo: fica a recusa de 2026-06 do principal", () => {
    const [b, a] = [id(20, 1), id(20, 2)];
    sql(`
      insert into public.contacts (id, organization_id, name, consent)
        values ('${b}', '${ORG}', 'Vera', '{"marketing": {"granted_at": null, "declined_at": "2026-06"}}'::jsonb);
      insert into public.contacts (id, organization_id, name, consent)
        values ('${a}', '${ORG}', 'Vera A', '{"marketing": {"granted_at": null, "declined_at": "2026-09", "revoked_at": "2026-01"}}'::jsonb);
    `);
    mesclar(b, [a]);
    expect(recusaDeMarketing(b)).toBe("2026-06");
    expect(
      sql(`select coalesce(consent->'marketing'->>'revoked_at', '-') from public.contacts where id = '${b}';`),
    ).toBe("-");
  });

  it("outra organização: secundário de fora é recusado e nada muda; contato da outra org fica intacto", () => {
    const [b, estranho, vizinho] = [id(7, 1), id(7, 2), id(7, 3)];
    sql(`
      insert into public.contacts (id, organization_id, name) values ('${b}', '${ORG}', 'Helena');
      insert into public.contacts (id, organization_id, name, is_personal, consent)
        values ('${estranho}', '${OUTRA}', 'Helena Outra', true,
                '{"marketing": {"granted_at": null, "declined_at": "2026-05-01T00:00:00Z"}}'::jsonb);
      insert into public.contacts (id, organization_id, name, consent)
        values ('${vizinho}', '${OUTRA}', 'Vizinho', '{"marketing": {"granted_at": "2026-01-01T00:00:00Z"}}'::jsonb);
    `);
    let erro = "";
    try {
      mesclar(b, [estranho]);
    } catch (e) {
      erro = motivoDoErro(e);
    }
    expect(erro).toContain("contato_secundario_indisponivel");
    expect(
      sql(`select is_personal || '|' || coalesce(consent->'marketing'->>'declined_at', '-') || '|' || (is_merged_into is null)
             from public.contacts where id = '${b}';`),
    ).toBe("false|-|true");
    expect(
      sql(`select (is_merged_into is null) || '|' || is_personal from public.contacts where id = '${estranho}';`),
    ).toBe("true|true");

    // Uma fusão na ORG não toca o contato da outra organização.
    const a = id(7, 4);
    sql(`
      insert into public.contacts (id, organization_id, name, is_personal, consent)
        values ('${a}', '${ORG}', 'Helena A', true, '{"marketing": {"granted_at": null, "declined_at": "2026-06-01T00:00:00Z"}}'::jsonb);
    `);
    mesclar(b, [a]);
    expect(recusaDeMarketing(b)).toBe("2026-06-01T00:00:00Z");
    expect(
      sql(`select coalesce(consent->'marketing'->>'declined_at', '-') || '|' || is_personal || '|' || (is_merged_into is null)
             from public.contacts where id = '${vizinho}';`),
    ).toBe("-|false|true");
  });
});
