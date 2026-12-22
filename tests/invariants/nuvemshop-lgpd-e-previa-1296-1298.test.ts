import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import { sql } from "./gov-helpers";

const ORG = "b1296000-0000-4000-8000-000000000001";
const ler = (arquivo: string) => readFileSync(`supabase/migrations/${arquivo}`, "utf8");
const M1296 = ler("20261222122300_1296_nuvemshop_lgpd_idempotencia.sql");
const M1297 = ler("20261222122400_1297_lgpd_redact_guarda_so_o_id.sql");
const M1298 = ler("20261222122500_1298_previa_da_conversa_tem_indice.sql");

const organizacao = `insert into organizations(id,slug,legal_name,display_name)
  values ('${ORG}','nuvem-1296','Sintética','Sintética');`;
const ponteiro = (externo: string, quando: string) => `insert into webhook_events_log
  (organization_id,provider,http_method,raw_body,event_type,external_id,received_at)
  values ('${ORG}','nuvemshop','POST','{}','customer/redact','${externo}','${quando}');`;

describe("1296 — reentrega do aviso da Nuvemshop", () => {
  it("apaga a repetida, fica a mais antiga e o índice recusa a próxima", () => {
    const out = sql(`begin;
      ${organizacao}
      drop index if exists uniq_webhook_events_log_nuvemshop;
      ${ponteiro("a", "2026-01-01T00:00:00Z")}
      ${ponteiro("a", "2026-01-02T00:00:00Z")}
      ${ponteiro("b", "2026-01-03T00:00:00Z")}
      ${M1296}
      ${M1296}
      select 'R:' || string_agg(external_id || '@' || extract(day from received_at), ',' order by external_id)
        from webhook_events_log where organization_id='${ORG}';
      do $$ begin
        ${ponteiro("a", "2026-01-04T00:00:00Z")}
        raise exception 'aceitou repetida';
      exception when unique_violation then null; end $$;
      rollback;`);
    expect(out).toContain("R:a@1,b@3");
  });
});

describe("1297 — pedido ainda não concluído fica inteiro", () => {
  it("reaplicar a migration não reduz a exclusão aberta nem a que está em revisão", () => {
    const pedido = (status: string) => `insert into lgpd_requests
      (organization_id,request_type,source,status,received_at,due_at,request_payload)
      values ('${ORG}','redact','nuvemshop','${status}',now(),now(),'{"customer":{"id":7,"email":"x@example.test"}}');`;
    const out = sql(`begin;
      ${organizacao}
      ${pedido("received")}
      ${pedido("pending_review")}
      ${M1297}
      ${M1297}
      select 'R:' || string_agg(status || '=' || (request_payload->'customer'->>'email'), ';' order by status)
        from lgpd_requests where organization_id='${ORG}';
      rollback;`);
    expect(out).toContain("R:pending_review=x@example.test;received=x@example.test");
  });
});

describe("1297 — o pedido concluído guarda só a prova", () => {
  const PAYLOAD = `{"customer":{"id":7,"email":"x@example.test","name":"Fulana"},"email":"x@example.test","store_id":"1","webhook_log_id":"w","delivery":{"method":"email","address":"x@example.test"}}`;
  const SO_A_PROVA = { customer: { id: 7 }, store_id: "1", webhook_log_id: "w", delivery: { method: "email" } };
  const pedido = (status: string) => `insert into lgpd_requests
      (organization_id,request_type,source,status,received_at,due_at,request_payload)
      values ('${ORG}','data_request','nuvemshop','${status}',now(),now(),'${PAYLOAD}');`;
  const ler = (saida: string, chave: string) =>
    JSON.parse(saida.split("\n").find((l) => l.startsWith(chave))!.slice(chave.length));

  it("ao concluir perde e-mail e endereço; aberto e em revisão seguem inteiros", () => {
    const out = sql(`begin;
      ${organizacao}
      ${pedido("received")}
      select 'ABERTO:' || request_payload::text from lgpd_requests where organization_id='${ORG}';
      update lgpd_requests set status='pending_review' where organization_id='${ORG}';
      select 'REVISAO:' || request_payload::text from lgpd_requests where organization_id='${ORG}';
      update lgpd_requests set status='completed', completed_at=now() where organization_id='${ORG}';
      select 'CONCLUIDO:' || request_payload::text from lgpd_requests where organization_id='${ORG}';
      rollback;`);
    expect(ler(out, "ABERTO:")).toEqual(JSON.parse(PAYLOAD));
    expect(ler(out, "REVISAO:")).toEqual(JSON.parse(PAYLOAD));
    expect(ler(out, "CONCLUIDO:")).toEqual(SO_A_PROVA);
  });

  it("os já concluídos são reduzidos pela migration, que pode rodar de novo", () => {
    const out = sql(`begin;
      ${organizacao}
      drop trigger if exists trg_lgpd_pedido_concluido on lgpd_requests;
      ${pedido("completed")}
      ${M1297}
      ${M1297}
      select 'CONCLUIDO:' || request_payload::text from lgpd_requests where organization_id='${ORG}';
      rollback;`);
    expect(ler(out, "CONCLUIDO:")).toEqual(SO_A_PROVA);
  });
});

describe("1298 — índice da prévia", () => {
  it("existe e reaplicar não quebra", () => {
    const out = sql(`${M1298}
      select 'R:' || indexdef from pg_indexes where indexname='idx_conversations_preview_trgm';`);
    expect(out).toContain("gin_trgm_ops");
  });
});
