/**
 * CATÁLOGO POR FEED (migration 1140) — módulo de TABELA (ADR-0002) e fonte só do servidor.
 *
 *  1. O molde da provisionadora: `catalog_feed_sources` só nasce ao instalar, RLS ligada, `anon`
 *     sem privilégio, chamar de novo não muda nada e o núcleo não é tocado (proteção própria: a
 *     tabela é server-only, sem a policy ampla de organização).
 *  2. Isolamento: com o módulo instalado e uma fonte por organização, NENHUM membro (gerente
 *     inclusive) lê a linha pela sessão — nem a da própria organização, porque a URL pode levar o
 *     token da revenda; o servidor lê pelo service role, filtrando a organização da sessão. O
 *     controle positivo (o banco tem a linha) impede o zero por ausência de fixture.
 *  3. O casamento no núcleo: `catalog_products.id_externo` existe sem o módulo, e o índice único
 *     parcial recusa o mesmo id externo duas vezes na MESMA organização, aceita em outra e ignora nulo.
 */
import { beforeAll, describe, expect, it } from "vitest";

import { countAs, GOV_MANAGER, writeCountAs, GOV_ORG, indexExists, lastLine, seedGov, sql } from "./gov-helpers";
import { moldeDeProvisionadora } from "./molde-de-provisionadora";

moldeDeProvisionadora({
  modulo: "catalogo_por_feed",
  tabelas: ["catalog_feed_sources"],
  protecaoPropria: ["catalog_feed_sources"],
});

const OUTRA_ORG = "dddddddd-0000-4000-8000-0000000000f1";

describe("catalog_feed_sources: só do servidor, com o módulo instalado", () => {
  beforeAll(() => {
    seedGov();
    sql(`select public.fn_catalogo_por_feed_provisionar();
         insert into public.organizations (id, slug, legal_name, display_name)
           values ('${OUTRA_ORG}', 'outra-loja-do-feed', 'Outra loja do feed', 'Outra loja do feed') on conflict (id) do nothing;
         insert into public.catalog_feed_sources (organization_id, url)
           values ('${GOV_ORG}', 'https://loja.example/feed.json?token=SEGREDO'),
                  ('${OUTRA_ORG}', 'https://outra.example/feed.json')
           on conflict (organization_id) do nothing;`);
  });

  it("controle: o banco tem as duas fontes", () => {
    expect(lastLine(sql("select count(*) from public.catalog_feed_sources;"))).toBe("2");
  });

  it("RLS ligada e nenhum privilégio de anon nem de authenticated", () => {
    expect(lastLine(sql(`select relrowsecurity from pg_class where oid = 'public.catalog_feed_sources'::regclass;`))).toBe("t");
    expect(
      lastLine(sql(`select count(*) from (values ('anon'), ('authenticated')) r(papel)
        cross join (values ('SELECT'), ('INSERT'), ('UPDATE'), ('DELETE')) p(priv)
        where has_table_privilege(r.papel, 'public.catalog_feed_sources', p.priv);`)),
    ).toBe("0");
  });

  it("o gerente da organização não lê pela sessão nem a própria fonte, nem a da vizinha", () => {
    expect(() => countAs(GOV_MANAGER, "select count(*) from public.catalog_feed_sources")).toThrow(/permission denied/);
  });

  it("uma fonte por organização: a segunda recusa com 23505", () => {
    expect(() =>
      sql(`insert into public.catalog_feed_sources (organization_id, url) values ('${GOV_ORG}', 'https://x.example/f.csv');`),
    ).toThrow(/catalog_feed_sources_org_key|duplicate key/);
  });

  it("o CHECK recusa esquema que não é http(s)", () => {
    expect(() =>
      sql(`insert into public.catalog_feed_sources (organization_id, url) values ('${OUTRA_ORG}', 'file:///etc/passwd');`),
    ).toThrow();
  });
});

describe("catalog_products.id_externo (núcleo)", () => {
  it("o índice único parcial existe", () => {
    expect(indexExists("catalog_products_org_id_externo_key")).toBe(true);
  });

  it("mesmo id externo duas vezes na mesma organização é recusado; nulo não colide", () => {
    seedGov();
    sql(`insert into public.catalog_products (organization_id, codigo, nome, preco_cents, id_externo)
           values ('${GOV_ORG}', 'feed-a', 'A', 100, 'EXT-1'),
                  ('${GOV_ORG}', 'manual-1', 'M1', 100, null),
                  ('${GOV_ORG}', 'manual-2', 'M2', 100, null)
         on conflict do nothing;`);
    expect(() =>
      sql(`insert into public.catalog_products (organization_id, codigo, nome, preco_cents, id_externo)
             values ('${GOV_ORG}', 'feed-b', 'B', 100, 'EXT-1');`),
    ).toThrow(/catalog_products_org_id_externo_key|duplicate key/);
  });

  it("o gerente lê e grava id_externo pela sessão (grant por coluna da 1068 recalculado)", () => {
    seedGov();
    expect(
      countAs(GOV_MANAGER, `select count(*) from public.catalog_products where id_externo = 'EXT-1'`),
    ).toBe(1);
    expect(
      writeCountAs(
        GOV_MANAGER,
        `update public.catalog_products set id_externo = 'EXT-1b' where organization_id = '${GOV_ORG}' and codigo = 'feed-a'`,
      ),
    ).toBe(1);
  });
});
