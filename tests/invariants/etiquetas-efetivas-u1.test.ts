/**
 * Etiquetas EFETIVAS do negócio no banco (migration 1180, parte 1 de 4 da
 * unificação das etiquetas no contato).
 *
 *   - `tags_efetivas(crm_leads)` = contato + negócio, normalizada
 *     (left(lower(btrim), 40)), sem repetir; negócio sem contato = só as dele;
 *     contato de OUTRA organização (FK cruzada) nunca entra;
 *   - paridade com `etiquetasEfetivas` (TS) nos mesmos casos;
 *   - `fn_contato_remover_etiquetas` remove pela régua lower(btrim), devolve
 *     {tags, removidas}, cala para outra organização, e só o service_role executa;
 *   - o Desempenho conta o negócio cuja etiqueta está só no contato.
 *
 * Roda só no CI e em `pnpm test:db` (precisa de Postgres).
 */
import { randomUUID } from "node:crypto";
import pg from "pg";
import { afterAll, describe, expect, it } from "vitest";

import { etiquetasEfetivas } from "@/lib/contacts/etiquetas-efetivas";

const pool = new pg.Pool({
  connectionString: `postgresql://postgres:postgres@127.0.0.1:${process.env.TEST_DB_PORT ?? 54329}/postgres`,
  max: 4,
});
afterAll(() => pool.end());

async function organizacao() {
  const org = randomUUID();
  const pipeline = randomUUID();
  const stage = randomUUID();
  await pool.query(
    "insert into organizations(id,slug,legal_name,display_name) values($1::uuid,$1::text,'Etq','Etq')",
    [org],
  );
  await pool.query("insert into crm_pipelines(id,organization_id,name,slug) values($1::uuid,$2,'Funil',$1::text)", [
    pipeline,
    org,
  ]);
  await pool.query(
    "insert into crm_stages(id,organization_id,pipeline_id,name,slug,position) values($1,$2,$3,'Entrada','entrada',1)",
    [stage, org, pipeline],
  );
  return { org, pipeline, stage };
}

async function contato(org: string, tags: string[]) {
  const id = randomUUID();
  await pool.query("insert into contacts(id,organization_id,display_name,tags) values($1,$2,'Contato',$3)", [
    id,
    org,
    tags,
  ]);
  return id;
}

async function negocio(o: { org: string; pipeline: string; stage: string }, contatoId: string | null, tags: string[]) {
  const id = randomUUID();
  await pool.query(
    "insert into crm_leads(id,organization_id,pipeline_id,stage_id,title,contact_id,tags) values($1,$2,$3,$4,'Negócio',$5,$6)",
    [id, o.org, o.pipeline, o.stage, contatoId, tags],
  );
  return id;
}

const efetivas = async (lead: string) =>
  (await pool.query("select public.tags_efetivas(l) as t from crm_leads l where l.id = $1", [lead])).rows[0]
    .t as string[];

describe("tags_efetivas(crm_leads)", () => {
  it("soma contato + negócio, normalizada, contato primeiro, sem repetir — igual ao TS", async () => {
    const o = await organizacao();
    const longa = "Cliente indicado pelo programa de parceiros 2026 extra";
    const doContato = ["vip", "Indicação"];
    const doNegocio = [" VIP ", "Meta_Ads", "", longa];
    const c = await contato(o.org, doContato);
    const l = await negocio(o, c, doNegocio);
    const banco = await efetivas(l);
    expect(banco).toEqual(["vip", "indicação", "meta_ads", longa.toLowerCase().slice(0, 40)]);
    expect(banco).toEqual(etiquetasEfetivas(doContato, doNegocio));
  });

  it("negócio sem contato: só as do negócio", async () => {
    const o = await organizacao();
    const l = await negocio(o, null, ["Quente", "quente "]);
    expect(await efetivas(l)).toEqual(["quente"]);
    expect(await efetivas(l)).toEqual(etiquetasEfetivas(null, ["Quente", "quente "]));
  });

  it("contato de OUTRA organização (FK cruzada) nunca mistura etiquetas", async () => {
    const a = await organizacao();
    const b = await organizacao();
    const daOutra = await contato(b.org, ["segredo-da-outra"]);
    // O gatilho de escrita recusa o vínculo cruzado ("Contato não encontrado"):
    // a linha corrompida é plantada com os gatilhos desligados, como num banco
    // legado — é ela que a leitura não pode misturar.
    const l = randomUUID();
    const client = await pool.connect();
    try {
      await client.query("set session_replication_role = replica");
      await client.query(
        "insert into crm_leads(id,organization_id,pipeline_id,stage_id,title,contact_id,tags) values($1,$2,$3,$4,'Negócio',$5,$6)",
        [l, a.org, a.pipeline, a.stage, daOutra, ["minha"]],
      );
    } finally {
      await client.query("set session_replication_role = origin");
      client.release();
    }
    expect(await efetivas(l)).toEqual(["minha"]);
  });

  it("anon não executa; authenticated e service_role executam", async () => {
    const { rows } = await pool.query(
      `select r, has_function_privilege(r, 'public.tags_efetivas(public.crm_leads)', 'execute') as pode
         from unnest(array['anon','authenticated','service_role']) r`,
    );
    expect(Object.fromEntries(rows.map((x) => [x.r, x.pode]))).toEqual({
      anon: false,
      authenticated: true,
      service_role: true,
    });
  });
});

describe("fn_contato_remover_etiquetas", () => {
  const remover = async (org: string, c: string, etiquetas: string[]) =>
    (await pool.query("select public.fn_contato_remover_etiquetas($1,$2,$3) as r", [org, c, etiquetas])).rows[0].r as
      | { tags: string[]; removidas: string[] }
      | null;
  const tagsDe = async (c: string) =>
    (await pool.query("select tags from contacts where id = $1", [c])).rows[0].tags as string[];

  it("remove pela régua lower(btrim) e devolve o que ficou e o que saiu", async () => {
    const o = await organizacao();
    const c = await contato(o.org, ["vip", "quente", "indicação"]);
    expect(await remover(o.org, c, [" VIP ", "Quente"])).toEqual({ tags: ["indicação"], removidas: ["vip", "quente"] });
    expect(await tagsDe(c)).toEqual(["indicação"]);
  });

  it("nada a remover: não escreve e devolve removidas vazio", async () => {
    const o = await organizacao();
    const c = await contato(o.org, ["vip"]);
    expect(await remover(o.org, c, ["outra"])).toEqual({ tags: ["vip"], removidas: [] });
  });

  it("contato de outra organização: nulo e nada muda", async () => {
    const a = await organizacao();
    const b = await organizacao();
    const c = await contato(b.org, ["vip"]);
    expect(await remover(a.org, c, ["vip"])).toBeNull();
    expect(await tagsDe(c)).toEqual(["vip"]);
  });

  it("lista vazia é recusada (22023)", async () => {
    const o = await organizacao();
    const c = await contato(o.org, ["vip"]);
    await expect(remover(o.org, c, [])).rejects.toMatchObject({ code: "22023" });
  });

  it("só o service_role executa", async () => {
    const { rows } = await pool.query(
      `select r, has_function_privilege(r, 'public.fn_contato_remover_etiquetas(uuid, uuid, text[])', 'execute') as pode
         from unnest(array['anon','authenticated','service_role']) r`,
    );
    expect(Object.fromEntries(rows.map((x) => [x.r, x.pode]))).toEqual({
      anon: false,
      authenticated: false,
      service_role: true,
    });
  });
});

describe("Desempenho pela soma", () => {
  it("o negócio com a etiqueta só no contato entra no filtro, nas opções e nas grafias", async () => {
    const o = await organizacao();
    const c = await contato(o.org, ["vip"]);
    await negocio(o, c, []);
    await negocio(o, null, ["outra"]);
    const { rows } = await pool.query(
      "select public.fn_desempenho_negocios($1, now() - interval '1 day', now() + interval '1 day', null, null, 'VIP') as j",
      [o.org],
    );
    const j = rows[0].j as { tag: string; cartoes: { criados: { quantidade: number } }; tags: Array<{ chave: string }> };
    expect(j.tag).toBe("vip");
    expect(j.cartoes.criados.quantidade).toBe(1);
    expect(j.tags.map((t) => t.chave).sort()).toEqual(["outra", "vip"]);
    const g = await pool.query("select public.fn_desempenho_grafias_da_tag($1, 'vip') as g", [o.org]);
    expect(g.rows[0].g).toEqual(["vip"]);
  });
});
