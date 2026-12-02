import { beforeAll, describe, expect, it } from "vitest";

import { sql } from "./gov-helpers";

/**
 * Desempenho filtra pela TAG DO NEGÓCIO — migration 1057.
 *
 * `fn_desempenho_negocios(..., p_tag)` e `fn_desempenho_grafias_da_tag`, no banco
 * do baseline, sob a role `authenticated` com o JWT de cada pessoa: as duas são
 * SECURITY INVOKER, então é a RLS de verdade que escopa o atendente.
 *
 * O que se prova:
 *   1. sem tag, o resultado é o de antes (todos os negócios do escopo);
 *   2. com tag, cartões, série, etapas, movimentações e ranking contam só os
 *      negócios que a carregam, pela régua lower(btrim) (" VIP " = "vip");
 *   3. a tag de OUTRA organização não vaza (nem na conta, nem nas opções, nem
 *      nas grafias);
 *   4. o atendente de carteira fechada continua vendo só o dele, com e sem tag;
 *   5. as opções de tag vêm do recorte sem o filtro de tag, e a chamada antiga
 *      de 5 argumentos segue funcionando.
 *
 * Janela [01/07 00:00, 04/07 00:00) de São Paulo. Namespace d9811057… exclusivo
 * deste arquivo. Sem PII.
 */

const ORG = "d9811057-0000-4000-8000-000000000001";
const OUTRA = "d9811057-0000-4000-8000-000000000002";
const A = "d9811057-1111-4000-8000-000000000001"; // agent
const B = "d9811057-1111-4000-8000-000000000002"; // agent
const M = "d9811057-1111-4000-8000-000000000003"; // manager
const X = "d9811057-1111-4000-8000-000000000004"; // admin da OUTRA
const P1 = "d9811057-5555-4000-8000-000000000001";
const PX = "d9811057-5555-4000-8000-000000000002";
const S1 = "d9811057-6666-4000-8000-000000000001";
const S2 = "d9811057-6666-4000-8000-000000000002";
const SX = "d9811057-6666-4000-8000-000000000003";
const C1 = "d9811057-3333-4000-8000-000000000001";
const CX = "d9811057-3333-4000-8000-000000000002";
const L1 = "d9811057-7777-4000-8000-000000000001";
const L2 = "d9811057-7777-4000-8000-000000000002";
const L3 = "d9811057-7777-4000-8000-000000000003";
const L4 = "d9811057-7777-4000-8000-000000000004";
const LX = "d9811057-7777-4000-8000-000000000005";

const FROM = "2026-07-01T03:00:00+00";
const TO = "2026-07-04T03:00:00+00";

beforeAll(() => {
  sql(`
    set session_replication_role = replica;

    insert into auth.users (id, email) values
      ('${A}', 'tag-a@invariant.test'), ('${B}', 'tag-b@invariant.test'),
      ('${M}', 'tag-m@invariant.test'), ('${X}', 'tag-x@invariant.test')
    on conflict do nothing;

    insert into public.organizations (id, slug, legal_name, display_name, timezone) values
      ('${ORG}', 'tag-org', 'Tag Org', 'Tag Org', 'America/Sao_Paulo'),
      ('${OUTRA}', 'tag-outra', 'Tag Outra', 'Tag Outra', 'America/Sao_Paulo')
    on conflict do nothing;

    insert into public.user_organizations (user_id, organization_id, role, accepted_at) values
      ('${A}', '${ORG}', 'agent', now()),
      ('${B}', '${ORG}', 'agent', now()),
      ('${M}', '${ORG}', 'manager', now()),
      ('${X}', '${OUTRA}', 'admin', now())
    on conflict do nothing;

    insert into public.crm_pipelines (id, organization_id, name, slug, position) values
      ('${P1}', '${ORG}', 'Vendas', 'vendas', 1000),
      ('${PX}', '${OUTRA}', 'Outra', 'outra', 1000)
    on conflict do nothing;
    insert into public.crm_stages (id, organization_id, pipeline_id, name, slug, position) values
      ('${S1}', '${ORG}', '${P1}', 'Novo', 'novo', 1000),
      ('${S2}', '${ORG}', '${P1}', 'Proposta', 'proposta', 2000),
      ('${SX}', '${OUTRA}', '${PX}', 'Entrada', 'entrada', 1000)
    on conflict do nothing;

    insert into public.contacts (id, organization_id, display_name) values
      ('${C1}', '${ORG}', 'Tag Contato 1'), ('${CX}', '${OUTRA}', 'Tag Contato X')
    on conflict do nothing;

    -- L1 (A) "VIP", L2 (A) " vip " e "Indicação", L3 (B) "vip", L4 (B) sem tag.
    -- LX, da OUTRA, também "vip" e "Só da outra".
    insert into public.crm_leads (id, organization_id, pipeline_id, stage_id, contact_id, title, status, owner_user_id, value_cents, currency, created_at, closed_at, tags) values
      ('${L1}', '${ORG}', '${P1}', '${S1}', '${C1}', 'L1', 'open', '${A}', 10000, 'BRL', '2026-07-01T15:00:00Z', null, array['VIP']),
      ('${L2}', '${ORG}', '${P1}', '${S2}', '${C1}', 'L2', 'won',  '${A}', 20000, 'BRL', '2026-07-01T15:00:00Z', '2026-07-02T15:00:00Z', array[' vip ', 'Indicação']),
      ('${L3}', '${ORG}', '${P1}', '${S2}', '${C1}', 'L3', 'won',  '${B}', 5000,  'BRL', '2026-07-02T15:00:00Z', '2026-07-02T18:00:00Z', array['vip']),
      ('${L4}', '${ORG}', '${P1}', '${S1}', '${C1}', 'L4', 'open', '${B}', 3000,  'BRL', '2026-07-02T15:00:00Z', null, array[]::text[]),
      ('${LX}', '${OUTRA}', '${PX}', '${SX}', '${CX}', 'LX', 'won', '${X}', 999, 'BRL', '2026-07-01T15:00:00Z', '2026-07-02T15:00:00Z', array['vip', 'Só da outra'])
    on conflict do nothing;

    insert into public.crm_lead_activities (organization_id, lead_id, source_module, type, payload, performed_at) values
      ('${ORG}', '${L2}', 'crm', 'stage_changed', '{"to_stage_id":"${S2}"}', '2026-07-01T16:00:00Z'),
      ('${ORG}', '${L4}', 'crm', 'stage_changed', '{"to_stage_id":"${S1}"}', '2026-07-02T16:00:00Z');

    set session_replication_role = origin;
  `);
});

type Json = Record<string, unknown>;

function comoPessoa(pessoa: string, consulta: string): string {
  const out = sql(`
    set role authenticated;
    do $c$ begin perform set_config('request.jwt.claims', '{"sub":"${pessoa}"}', false); end $c$;
    select 'J:' || (${consulta})::text;
  `);
  const linha = out.split("\n").find((l) => l.startsWith("J:"));
  if (!linha) throw new Error(`saída inesperada: ${out}`);
  return linha.slice(2);
}

function negocios(pessoa: string, opts: { org?: string; tag?: string | null; funil?: string } = {}): Json {
  const tag = opts.tag == null ? "null" : `'${opts.tag.replace(/'/g, "''")}'`;
  const funil = opts.funil ? `'${opts.funil}'::uuid` : "null";
  return JSON.parse(
    comoPessoa(
      pessoa,
      `public.fn_desempenho_negocios('${opts.org ?? ORG}', '${FROM}', '${TO}', ${funil}, null, ${tag})`,
    ),
  ) as Json;
}

function grafias(pessoa: string, tag: string, org = ORG): string[] {
  return JSON.parse(
    comoPessoa(pessoa, `to_jsonb(public.fn_desempenho_grafias_da_tag('${org}', '${tag.replace(/'/g, "''")}'))`),
  ) as string[];
}

const cartao = (j: Json, nome: string) => (j.cartoes as Record<string, unknown>)[nome];
const ranking = (j: Json) =>
  (j.atendentes as Array<Record<string, unknown>>).map((r) => [r.user_id, r.criados, r.ganhos]);

describe("fn_desempenho_negocios com p_tag", () => {
  it("sem tag: o resultado de antes, com todos os negócios do escopo", () => {
    const j = negocios(M);
    expect(j.tag).toBeNull();
    expect(cartao(j, "criados")).toEqual({ quantidade: 4, valor_cents: 38000 });
    expect(cartao(j, "ganhos")).toEqual({ quantidade: 2, valor_cents: 25000 });
    expect(cartao(j, "carteira")).toEqual({ quantidade: 2, valor_cents: 13000 });
    expect((j.movimentacoes as { total: number }).total).toBe(2);
  });

  it("a chamada antiga, de 5 argumentos, continua valendo e dá o mesmo que sem tag", () => {
    const antiga = JSON.parse(
      comoPessoa(M, `public.fn_desempenho_negocios('${ORG}', '${FROM}', '${TO}', null, null)`),
    ) as Json;
    expect(antiga.cartoes).toEqual(negocios(M).cartoes);
  });

  it("com tag: cartões, série, etapas, movimentações e ranking só dos negócios com ela (lower/btrim)", () => {
    for (const forma of ["vip", " VIP ", "Vip"]) {
      const j = negocios(M, { tag: forma, funil: P1 });
      expect(j.tag).toBe("vip");
      expect(cartao(j, "criados")).toEqual({ quantidade: 3, valor_cents: 35000 });
      expect(cartao(j, "ganhos")).toEqual({ quantidade: 2, valor_cents: 25000 });
      expect(cartao(j, "em_aberto")).toEqual({ quantidade: 1, valor_cents: 10000 });
      expect(cartao(j, "carteira")).toEqual({ quantidade: 1, valor_cents: 10000 });
      expect((j.diario as Array<Record<string, number>>).map((d) => d.criados)).toEqual([2, 1, 0]);
      expect((j.etapas as Array<Record<string, unknown>>).map((e) => [e.nome, e.quantidade])).toEqual([
        ["Novo", 1],
        ["Proposta", 0],
      ]);
      // L4 (sem tag) movimentou; não entra.
      expect((j.movimentacoes as { total: number }).total).toBe(1);
      expect(ranking(j)).toEqual([
        [A, 2, 1],
        [B, 1, 1],
      ]);
    }
  });

  it("tag que nenhum negócio carrega zera os números; vazia é sem filtro", () => {
    const nada = negocios(M, { tag: "inexistente" });
    expect(cartao(nada, "criados")).toEqual({ quantidade: 0, valor_cents: 0 });
    expect(nada.atendentes).toEqual([]);
    const vazia = negocios(M, { tag: "   " });
    expect(vazia.tag).toBeNull();
    expect(cartao(vazia, "criados")).toEqual({ quantidade: 4, valor_cents: 38000 });
  });

  it("as opções: tags em uso do recorte, agrupadas pela régua, sem o filtro de tag, sem a outra organização", () => {
    const sem = negocios(M);
    const com = negocios(M, { tag: "indicação" });
    expect(sem.tags).toEqual([
      { chave: "vip", rotulo: "VIP", quantidade: 3 },
      { chave: "indicação", rotulo: "Indicação", quantidade: 1 },
    ]);
    expect(com.tags).toEqual(sem.tags);
    expect(cartao(com, "criados")).toEqual({ quantidade: 1, valor_cents: 20000 });
  });

  it("a tag de outra organização não vaza: nem na conta, nem nas opções", () => {
    const daOutra = negocios(M, { tag: "só da outra" });
    expect(cartao(daOutra, "criados")).toEqual({ quantidade: 0, valor_cents: 0 });
    // O gerente pedindo a OUTRA organização: a RLS não lhe mostra nada de lá.
    const invasao = negocios(M, { org: OUTRA, tag: "vip" });
    expect(cartao(invasao, "criados")).toEqual({ quantidade: 0, valor_cents: 0 });
    expect(invasao.tags).toEqual([]);
    // E quem é de lá vê só o de lá.
    const x = negocios(X, { org: OUTRA, tag: "vip" });
    expect(cartao(x, "criados")).toEqual({ quantidade: 1, valor_cents: 999 });
  });

  it("atendente de carteira fechada vê só o dele, com e sem tag, e só as tags dele", () => {
    const a = negocios(A);
    expect(cartao(a, "criados")).toEqual({ quantidade: 2, valor_cents: 30000 });
    const aVip = negocios(A, { tag: "vip" });
    expect(cartao(aVip, "criados")).toEqual({ quantidade: 2, valor_cents: 30000 });
    expect(ranking(aVip)).toEqual([[A, 2, 1]]);
    const b = negocios(B, { tag: "vip" });
    expect(cartao(b, "criados")).toEqual({ quantidade: 1, valor_cents: 5000 });
    expect((negocios(B).tags as Array<{ chave: string }>).map((t) => t.chave)).toEqual(["vip"]);
  });
});

describe("fn_desempenho_grafias_da_tag", () => {
  it("devolve as grafias gravadas que a régua alcança, só da organização e do que a pessoa vê", () => {
    expect(grafias(M, " VIP ").sort()).toEqual([" vip ", "VIP", "vip"].sort());
    expect(grafias(A, "vip").sort()).toEqual([" vip ", "VIP"].sort());
    expect(grafias(M, "só da outra")).toEqual([]);
    expect(grafias(M, "vip", OUTRA)).toEqual([]);
    expect(grafias(M, "  ")).toEqual([]);
  });

  it("a lista filtrando por essas grafias (tags && grafias) dá o mesmo total dos cartões", () => {
    const total = comoPessoa(
      M,
      `(select count(*) from public.crm_leads l where l.organization_id = '${ORG}'
          and l.created_at >= '${FROM}' and l.created_at < '${TO}'
          and l.tags && public.fn_desempenho_grafias_da_tag('${ORG}', 'vip'))`,
    );
    expect(Number(total)).toBe((cartao(negocios(M, { tag: "vip" }), "criados") as { quantidade: number }).quantidade);
  });

  it("com centenas de grafias da mesma tag devolve no máximo 200, em ordem estável", () => {
    const LM = "d9811057-7777-4000-8000-0000000000aa";
    try {
      sql(`
        set session_replication_role = replica;
        insert into public.crm_leads (id, organization_id, pipeline_id, stage_id, contact_id, title, status, owner_user_id, created_at, tags)
        values ('${LM}', '${ORG}', '${P1}', '${S1}', '${C1}', 'LM', 'open', '${A}', '2026-01-01T15:00:00Z',
                (select array_agg(repeat(' ', n) || 'massa') from generate_series(1, 250) n));
        set session_replication_role = origin;
      `);
      const a = grafias(M, "massa");
      const b = grafias(M, "massa");
      expect(a).toHaveLength(200);
      expect(b).toEqual(a);
      expect([...a].sort()).toEqual(a);
    } finally {
      sql(`delete from public.crm_leads where id = '${LM}';`);
    }
  });

  it("nenhuma das duas é executável por anon", () => {
    const out = sql(`
      select 'G:' || has_function_privilege('anon', 'public.fn_desempenho_negocios(uuid, timestamptz, timestamptz, uuid, uuid, text)', 'execute')::text
        || ',' || has_function_privilege('anon', 'public.fn_desempenho_grafias_da_tag(uuid, text)', 'execute')::text
        || ',' || (select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace
                    where n.nspname = 'public' and p.proname = 'fn_desempenho_negocios')::text
        || ',' || (select bool_and(not prosecdef) from pg_proc p join pg_namespace n on n.oid = p.pronamespace
                    where n.nspname = 'public' and p.proname in ('fn_desempenho_negocios', 'fn_desempenho_grafias_da_tag'))::text;
    `);
    const linha = out.split("\n").find((l) => l.startsWith("G:"));
    // anon sem execute nas duas; UMA assinatura só (a de 5 argumentos saiu); as duas INVOKER.
    expect(linha).toBe("G:false,false,1,true");
  });
});
