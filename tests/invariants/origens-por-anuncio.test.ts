import { beforeAll, describe, expect, it } from "vitest";

import { sql } from "./gov-helpers";

/**
 * Vendas por ANÚNCIO (migration 1300), sob a role `authenticated` com o JWT do gerente.
 *
 *   - L1 (ganho, R$ 100): mensagem de abertura com anúncio 111, achada pela conversa do nascimento;
 *     o contato guarda OUTRO anúncio (999), o primeiro toque: não pode vencer;
 *   - L2 (ganho, R$ 300): nasceu do anúncio 111, mas o ÚLTIMO toque tem UTM: conta no criativo novo;
 *   - L3 (aberto): só `custom_fields.utm_content`, e o contato dele tem anúncio: vale o do negócio;
 *   - L4 (aberto): nada no negócio, vale o anúncio do contato;
 *   - L5 (ganho, R$ 900): último toque com UTM e sem utm_content: "(sem anúncio)", no fim apesar do valor;
 *   - L6 (aberto): mensagem com anúncio ANTERIOR aos 10 minutos: não é a que abriu;
 *   - L7 (aberto): prova de nascimento aponta a mensagem exata, fora da janela;
 *   - L8: contato anonimizado com anúncio: não conta de onde veio.
 * E a OUTRA organização, com um negócio do mesmo anúncio, não aparece.
 *
 * Namespace d1300…, exclusivo deste arquivo. Sem PII.
 */

const id = (g: string, n: number) => `d1300000-${g}-4000-8000-00000000000${n}`;
const ORG = id("0000", 1);
const ORG2 = id("0000", 2);
const M = id("1111", 1);
const FROM = "2026-12-01T00:00:00+00";
const TO = "2026-12-31T00:00:00+00";
const NASCEU = "2026-12-10T15:00:00Z";

beforeAll(() => {
  const contato = (n: number, meta: object, anonimo = false, org = ORG) =>
    `('${id("3333", n)}', '${org}', 'C${n}', '${JSON.stringify(meta)}', ${anonimo}, ${anonimo ? "now()" : "null"})`;
  const lead = (n: number, status: string, cents: number, campos: object, meta: object, org = ORG, c = n) =>
    `('${id("7777", n)}', '${org}', '${id("5555", org === ORG ? 1 : 2)}', '${id("6666", org === ORG ? 1 : 2)}', '${id("3333", c)}', 'L${n}', '${status}', 'BRL', ${cents}, '${NASCEU}', ${status === "won" ? "'2026-12-12T15:00:00Z'" : "null"}, '${JSON.stringify(campos)}', '${JSON.stringify(meta)}')`;
  const msg = (n: number, quando: string, adId: string, titulo: string) =>
    `('${id("9999", n)}', '${ORG}', '${id("8888", n)}', '${id("2222", 1)}', '${id("3333", n)}', 'text', 'inbound', '${quando}', '${quando}', '${JSON.stringify({ anuncio: { ad_id: adId, titulo } })}')`;
  const conversa = (n: number) => `('${id("8888", n)}', '${ORG}', '${id("2222", 1)}', '${id("3333", n)}')`;
  const nasc = (n: number) => `('${ORG}', '${id("7777", n)}', 'canal.ingest', '${id("8888", n)}', 'lead_created')`;
  const doContato = { ad_platform: "meta_ads", ad_id: "999", ad_title: "Primeiro toque" };

  sql(`
    set session_replication_role = replica;
    insert into auth.users (id, email) values ('${M}', 'anuncio-m@invariant.test');
    insert into public.organizations (id, slug, legal_name, display_name, timezone) values
      ('${ORG}', 'anuncio-org', 'A', 'A', 'America/Sao_Paulo'),
      ('${ORG2}', 'anuncio-org-2', 'B', 'B', 'America/Sao_Paulo');
    insert into public.user_organizations (user_id, organization_id, role, accepted_at)
      values ('${M}', '${ORG}', 'manager', now());
    insert into public.crm_pipelines (id, organization_id, name, slug, position) values
      ('${id("5555", 1)}', '${ORG}', 'V', 'vendas', 1000), ('${id("5555", 2)}', '${ORG2}', 'V', 'vendas', 1000);
    insert into public.crm_stages (id, organization_id, pipeline_id, name, slug, position) values
      ('${id("6666", 1)}', '${ORG}', '${id("5555", 1)}', 'N', 'novo', 1000),
      ('${id("6666", 2)}', '${ORG2}', '${id("5555", 2)}', 'N', 'novo', 1000);
    insert into public.contacts (id, organization_id, display_name, source_metadata, is_anonymized, anonymized_at) values
      ${[contato(1, doContato), contato(2, {}), contato(3, doContato), contato(4, doContato), contato(5, {}), contato(6, {}), contato(7, {}), contato(8, doContato, true), contato(9, {}, false, ORG2)].join(",\n")};
    insert into public.conversations (id, organization_id, channel_session_id, contact_id) values
      ${[1, 2, 6, 7].map(conversa).join(",\n")};
    insert into public.messages (id, organization_id, conversation_id, channel_session_id, contact_id, type, direction, sent_at, created_at, metadata) values
      ${[
        msg(1, "2026-12-10T14:59:50Z", "111", "Clareamento"),
        msg(2, "2026-12-10T14:59:50Z", "111", "Clareamento"),
        msg(6, "2026-12-10T14:30:00Z", "666", "Antigo"),
        msg(7, "2026-12-10T12:00:00Z", "777", "Da prova"),
      ].join(",\n")};
    insert into public.crm_leads (id, organization_id, pipeline_id, stage_id, contact_id, title, status, currency, value_cents, created_at, closed_at, custom_fields, source_metadata) values
      ${[
        lead(1, "won", 10000, {}, doContato),
        lead(2, "won", 30000, {}, { ultimo_toque: { utm_source: "ig", utm_content: "Video Novo", utm_campaign: "Dezembro" } }),
        lead(3, "open", 0, { utm_source: "fb", utm_content: "Carrossel" }, {}),
        lead(4, "open", 0, {}, {}),
        lead(5, "won", 90000, { utm_content: "Antigo" }, { ultimo_toque: { utm_source: "email" } }),
        lead(6, "open", 0, {}, {}),
        lead(7, "open", 0, {}, { meta_capi_lead_birth_v1: { message_id: id("9999", 7), ctwa_clid: "c" } }),
        lead(8, "open", 0, {}, {}),
        lead(9, "won", 70000, { utm_source: "ig", utm_content: "Video Novo" }, {}, ORG2),
      ].join(",\n")};
    insert into public.crm_lead_activities (organization_id, lead_id, source_module, source_id, type) values
      ${[1, 2, 6].map(nasc).join(", ")};
    set session_replication_role = origin;
  `);
});

function origens(): Record<string, unknown> {
  const out = sql(`
    set role authenticated;
    do $c$ begin perform set_config('request.jwt.claims', '{"sub":"${M}"}', false); end $c$;
    select 'J:' || public.fn_desempenho_origens('${ORG}', '${FROM}', '${TO}', null, null)::text;
  `);
  const linha = out.split("\n").find((l) => l.startsWith("J:"));
  if (!linha) throw new Error(`saída inesperada: ${out}`);
  return JSON.parse(linha.slice(2)) as Record<string, unknown>;
}

describe("fn_desempenho_origens por anúncio", () => {
  it("cada negócio conta no anúncio do último toque, e a ordem é a do valor ganho", () => {
    const j = origens();
    const linhas = (j.por_anuncio as Array<Record<string, unknown>>).map((o) => [
      o.chave, o.nome, o.campanha, o.total, o.ganhos, o.valor_ganho_cents,
    ]);
    expect(linhas).toEqual([
      ["video novo", "Video Novo", "Dezembro", 1, 1, 30000],
      ["111", "Clareamento", null, 1, 1, 10000],
      ["777", "Da prova", null, 1, 0, 0],
      ["999", "Primeiro toque", null, 1, 0, 0],
      ["carrossel", "Carrossel", null, 1, 0, 0],
      [null, null, null, 3, 1, 90000],
    ]);
    expect((j.cortado as Record<string, unknown>).ad).toBe(false);
  });

  it("a soma por anúncio fecha com a soma por origem", () => {
    const j = origens();
    const soma = (k: string) =>
      (j[k] as Array<Record<string, number>>).reduce((s, l) => s + (l.valor_ganho_cents ?? 0), 0);
    expect(soma("por_anuncio")).toBe(130000);
    expect(soma("por_anuncio")).toBe(soma("por_source"));
  });

  // Por último: muda os números que os casos de cima leem.
  it("venda registrada em negócio aberto conta no anúncio dele, e duas vendas não passam a taxa de 100%", () => {
    sql(`insert into public.crm_lead_vendas (organization_id, lead_id, valor_cents, data) values
      ('${ORG}', '${id("7777", 3)}', 4000, '2026-12-15'), ('${ORG}', '${id("7777", 3)}', 1500, '2026-12-16'),
      ('${ORG}', '${id("7777", 3)}', 9900, '2026-11-20');`);
    const j = origens();
    const linha = (j.por_anuncio as Array<Record<string, unknown>>).find((o) => o.chave === "carrossel");
    expect(linha).toMatchObject({ total: 1, ganhos: 2, valor_ganho_cents: 5500, taxa_de_ganho: 1 });
    const soma = (k: string) =>
      (j[k] as Array<Record<string, number>>).reduce((s, l) => s + (l.valor_ganho_cents ?? 0), 0);
    expect(soma("por_anuncio")).toBe(135500);
    expect(soma("por_source")).toBe(135500);
  });
});

describe("bucket da foto do perfil", () => {
  it("existe, é privado e só aceita imagem até 2 MB", () => {
    const lido = sql(
      `select public::text || '|' || file_size_limit || '|' || array_to_string(allowed_mime_types, ',') from storage.buckets where id = 'profile-avatars';`,
    );
    expect(lido.trim()).toBe("false|2097152|image/png,image/jpeg,image/webp");
  });
});
