/**
 * Migration 1083 (D-249 item 5): limpeza das linhas antigas do arquivo de webhook nas fontes que não são o WAHA.
 *
 * Planta linhas no formato antigo (token da captação, assinatura crua da Nuvemshop, credencial e assinatura
 * crua nos cabeçalhos de um canal), reaplica o corpo da migration DUAS vezes e confere o estado final e que
 * a segunda passada não muda nada.
 *
 * Roda via `pnpm test:db tests/invariants/arquivo-de-webhook-sem-segredo.test.ts`.
 */
import { createHash, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { beforeAll, describe, expect, it } from "vitest";

import { sql } from "./psql-transporte";

const MIGRATION = readFileSync(
  join(process.cwd(), "supabase/migrations/20261203190000_1083_arquivo_de_webhook_sem_segredo_nas_demais_fontes.sql"),
  "utf8",
);
const sha = (v: string) => `sha256:${createHash("sha256").update(v, "utf8").digest("hex")}`;

const ORG = randomUUID();
const PIPE = randomUUID();
const STAGE = randomUUID();
const FONTE = randomUUID();
const TOKEN = `tok${randomUUID().replace(/-/g, "")}`;
const L_CAPT = randomUUID();
const L_NUVEM = randomUUID();
const L_CANAL = randomUUID();
const L_WAHA = randomUUID();

function linha(id: string): Record<string, unknown> {
  const out = sql(`select row_to_json(w)::text from public.webhook_events_log w where id = '${id}';`).trim();
  return JSON.parse(out) as Record<string, unknown>;
}

beforeAll(() => {
  sql(`
    insert into public.organizations(id, slug, legal_name, display_name) values ('${ORG}', '${ORG}', 'Arquivo', 'Arquivo');
    insert into public.crm_pipelines(id, organization_id, name, slug) values ('${PIPE}', '${ORG}', 'Funil', 'funil');
    insert into public.crm_stages(id, organization_id, pipeline_id, name, slug, position) values ('${STAGE}', '${ORG}', '${PIPE}', 'Novo', 'novo', 1);
    insert into public.webhook_sources(id, organization_id, name, path_token, default_pipeline_id, default_stage_id)
      values ('${FONTE}', '${ORG}', 'Site', '${TOKEN}', '${PIPE}', '${STAGE}');
    insert into public.webhook_events_log(id, organization_id, provider, webhook_path_token, headers, raw_body, payload_parsed)
      values ('${L_CAPT}', '${ORG}', 'generic', '${TOKEN}', '{"user-agent":"x"}'::jsonb, '{}', '{"nome":"A"}'::jsonb);
    insert into public.webhook_events_log(id, organization_id, provider, headers, raw_body, signature_header)
      values ('${L_NUVEM}', '${ORG}', 'nuvemshop', '{"x-linkedstore-hmac-sha256":"deadbeef","cookie":"s=1"}'::jsonb, '{}', 'deadbeef');
    insert into public.webhook_events_log(id, organization_id, provider, headers, raw_body)
      values ('${L_CANAL}', '${ORG}', 'generic',
        '{"x-hub-signature-256":"sha256=abc","authorization":"Bearer x","asaas-access-token":"t","user-agent":"Meta"}'::jsonb, '{}');
    insert into public.webhook_events_log(id, organization_id, provider, headers, raw_body)
      values ('${L_WAHA}', '${ORG}', 'waha',
        '{"x-pathname":"/api/v1/webhooks/waha/${TOKEN}","x-forwarded-uri":"/x","x-matched-path":"/x","apikey":"k","x-access-token":"t","content-type":"application/json"}'::jsonb, '{}');
    -- jsonb que não é objeto não pode derrubar a migration
    insert into public.webhook_events_log(id, organization_id, provider, headers, raw_body)
      values ('${randomUUID()}', '${ORG}', 'generic', '"texto"'::jsonb, '{}');
  `);
  sql(MIGRATION);
});

describe("1083: o arquivo de webhook sem segredo nas demais fontes", () => {
  it("captação: o token sai e a fonte fica apontada pelo id", () => {
    const l = linha(L_CAPT);
    expect(l.webhook_path_token).toBeNull();
    expect(l.webhook_source_id).toBe(FONTE);
    expect(l.payload_parsed).toEqual({ nome: "A" });
  });

  it("Nuvemshop: assinatura em hash na coluna e no cabeçalho, cookie fora", () => {
    const l = linha(L_NUVEM);
    expect(l.signature_header).toBe(sha("deadbeef"));
    expect(l.headers).toEqual({ "x-linkedstore-hmac-sha256": sha("deadbeef") });
  });

  it("canal: credencial fora e assinatura em hash (mesmo formato do código)", () => {
    expect(linha(L_CANAL).headers).toEqual({ "x-hub-signature-256": sha("sha256=abc"), "user-agent": "Meta" });
  });

  it("x-pathname e irmãos saem de TODAS as linhas, inclusive do WAHA (o caminho traz o token)", () => {
    const l = linha(L_WAHA);
    expect(l.headers).toEqual({ "content-type": "application/json" });
    expect(JSON.stringify(l)).not.toContain(TOKEN);
  });

  it("idempotente: a segunda passada não muda nenhuma linha", () => {
    const antes = [L_CAPT, L_NUVEM, L_CANAL, L_WAHA].map(linha);
    sql(MIGRATION);
    expect([L_CAPT, L_NUVEM, L_CANAL, L_WAHA].map(linha)).toEqual(antes);
  });

  it("a fonte apagada solta o vínculo (on delete set null) sem apagar a linha", () => {
    sql(`delete from public.webhook_sources where id = '${FONTE}';`);
    expect(linha(L_CAPT).webhook_source_id).toBeNull();
  });
});
