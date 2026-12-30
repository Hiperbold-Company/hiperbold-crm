/**
 * CATÁLOGO DO WHATSAPP (migration 1320) — módulo de TABELA (ADR-0002) e fonte só do servidor.
 *
 *  1. O molde da provisionadora: `catalog_whatsapp_sources` só nasce ao instalar, RLS ligada, `anon` sem
 *     privilégio, chamar de novo não muda nada e o núcleo não é tocado.
 *  2. Isolamento: nenhum membro lê a linha pela sessão, e a conexão de uma organização não entra na
 *     fonte da outra (chave composta). O controle positivo impede o zero por ausência de fixture.
 *  3. Uma fonte por organização, e a conexão apagada leva a fonte junto sem levar os produtos.
 */
import { beforeAll, describe, expect, it } from "vitest";

import { countAs, GOV_MANAGER, GOV_ORG, lastLine, seedGov, sql } from "./gov-helpers";
import { moldeDeProvisionadora } from "./molde-de-provisionadora";

moldeDeProvisionadora({
  modulo: "catalogo_do_whatsapp",
  tabelas: ["catalog_whatsapp_sources"],
  protecaoPropria: ["catalog_whatsapp_sources"],
});

const OUTRA_ORG = "dddddddd-0000-4000-8000-0000000000f2";
const CONEXAO = "dddddddd-0000-4000-8000-0000000000a1";
const SEGUNDA = "dddddddd-0000-4000-8000-0000000000a2";
const DA_OUTRA = "dddddddd-0000-4000-8000-0000000000a3";

describe("catalog_whatsapp_sources, com o módulo instalado", () => {
  beforeAll(() => {
    seedGov();
    sql(`select public.fn_catalogo_do_whatsapp_provisionar();
         insert into public.organizations (id, slug, legal_name, display_name)
           values ('${OUTRA_ORG}', 'outra-loja-do-whatsapp', 'Outra loja', 'Outra loja') on conflict (id) do nothing;
         insert into public.channel_sessions (id, organization_id, waha_session_name, webhook_secret_encrypted)
           values ('${CONEXAO}', '${GOV_ORG}', 'cat-1320-a', '\\x00'::bytea),
                  ('${SEGUNDA}', '${GOV_ORG}', 'cat-1320-b', '\\x00'::bytea),
                  ('${DA_OUTRA}', '${OUTRA_ORG}', 'cat-1320-c', '\\x00'::bytea)
           on conflict (id) do nothing;
         insert into public.catalog_whatsapp_sources (organization_id, channel_session_id)
           values ('${GOV_ORG}', '${CONEXAO}'), ('${OUTRA_ORG}', '${DA_OUTRA}')
           on conflict (organization_id) do nothing;`);
  });

  it("controle: o banco tem as duas fontes", () => {
    expect(lastLine(sql("select count(*) from public.catalog_whatsapp_sources;"))).toBe("2");
  });

  it("RLS ligada e nenhum privilégio de anon nem de authenticated", () => {
    expect(
      lastLine(sql("select relrowsecurity from pg_class where oid = 'public.catalog_whatsapp_sources'::regclass;")),
    ).toBe("t");
    expect(
      lastLine(sql(`select count(*) from (values ('anon'), ('authenticated')) r(papel)
        cross join (values ('SELECT'), ('INSERT'), ('UPDATE'), ('DELETE')) p(priv)
        where has_table_privilege(r.papel, 'public.catalog_whatsapp_sources', p.priv);`)),
    ).toBe("0");
    expect(() => countAs(GOV_MANAGER, "select count(*) from public.catalog_whatsapp_sources")).toThrow(
      /permission denied/,
    );
  });

  it("a conexão de outra organização é recusada pela chave composta", () => {
    expect(() =>
      sql(`update public.catalog_whatsapp_sources set channel_session_id = '${DA_OUTRA}' where organization_id = '${GOV_ORG}';`),
    ).toThrow(/catalog_whatsapp_sources_conexao_fkey|foreign key/);
  });

  it("uma fonte por organização: a segunda recusa", () => {
    expect(() =>
      sql(`insert into public.catalog_whatsapp_sources (organization_id, channel_session_id) values ('${GOV_ORG}', '${SEGUNDA}');`),
    ).toThrow(/catalog_whatsapp_sources_org_key|duplicate key/);
  });

  it("apagar a conexão apaga a fonte e deixa os produtos", () => {
    sql(`insert into public.catalog_products (organization_id, codigo, nome, preco_cents, tipo_de_preco, id_externo, origem)
           values ('${GOV_ORG}', '90000000000000001', 'Sem preço', null, 'variavel', '90000000000000001', 'whatsapp');
         delete from public.channel_sessions where id = '${CONEXAO}';`);
    expect(
      lastLine(sql(`select count(*) from public.catalog_whatsapp_sources where organization_id = '${GOV_ORG}';`)),
    ).toBe("0");
    expect(
      lastLine(sql(`select count(*) from public.catalog_products where organization_id = '${GOV_ORG}' and origem = 'whatsapp' and ativo;`)),
    ).toBe("1");
  });
});
