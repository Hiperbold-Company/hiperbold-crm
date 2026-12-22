/**
 * O PEDIDO DE EXCLUSÃO SEM EVENTO VOLTA PARA A FILA, UMA VEZ SÓ.
 *
 * O webhook da loja grava o pedido e depois emite o evento. Se a emissão falha, a loja já
 * recebeu 200: sem a varredura do cron `lgpd-sla-watcher`, o pedido fica em `received`.
 * Aqui rodam a varredura e o worker de verdade, no Postgres instalado.
 */
import { randomUUID } from "node:crypto";
import pg from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { pgComoSupabase } from "../pg-como-supabase";

vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => database }));
vi.mock("@/lib/audit", () => ({ audit: vi.fn(async () => undefined) }));
vi.mock("@/lib/logger", () => ({ logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn() } }));

if (!process.env.TEST_DB_CONTAINER) throw new Error("rode via pnpm test:db");
const pool = new pg.Pool({
  host: "127.0.0.1",
  port: Number(process.env.TEST_DB_PORT ?? 54329),
  user: "postgres",
  password: "postgres",
  database: "postgres",
  max: 4,
});
const database = pgComoSupabase(pool);

import type { EventRow } from "@/lib/event-log/dispatcher";
import { reemitirPedidosParados } from "@/lib/lgpd/reemitir-pedido-parado";
import { LOJA_TROCOU_DE_EMPRESA } from "@/lib/lgpd/types";
import { processLgpdRedact } from "@/workers/lgpd-redact-worker";

const ORG = "13100000-0000-4000-8000-0000000000a1";
const OUTRA_ORG = "13100000-0000-4000-8000-0000000000a2";
const LOJA = "778899";

async function pedido(campos: { tipo?: string; status?: string; minutos?: number; contato?: string; payload?: object } = {}) {
  const id = randomUUID();
  const daLoja = campos.tipo === "store_redact";
  await pool.query(
    `insert into lgpd_requests (id, organization_id, request_type, source, contact_id, external_customer_id, status, received_at, updated_at, due_at, request_payload, scope, emergency)
     values ($1, $2, $3, 'nuvemshop', $4, '991', $5, now() - make_interval(mins => $6), now() - make_interval(mins => $6), now() + interval '15 days', $7::jsonb, $8, $9)`,
    [
      id, ORG, campos.tipo ?? "redact", campos.contato ?? null, campos.status ?? "received", campos.minutos ?? 45,
      JSON.stringify(campos.payload ?? (daLoja ? { store_id: LOJA } : {})), daLoja ? "tenant" : "contact", daLoja,
    ],
  );
  return id;
}
const eventos = async (id: string) =>
  (await pool.query<EventRow & { status: string }>(`select * from event_log where entity_id = $1 and event_type like 'lgpd.%received'`, [id])).rows;
const rodada = (minutosDepois = 0, admin = database) =>
  reemitirPedidosParados(admin, new Date(Date.now() + minutosDepois * 60_000));
async function lojaEm(org: string) {
  await pool.query(
    `insert into tenant_integrations (organization_id, provider, oauth_access_token_encrypted, webhook_secret_encrypted, store_metadata)
     values ($1, 'nuvemshop', '\\x00', '\\x00', $2::jsonb)`,
    [org, JSON.stringify({ store_id: LOJA })],
  );
}
const situacao = async (id: string) =>
  (await pool.query(`select status, error_message, request_payload from lgpd_requests where id = $1`, [id])).rows[0];

beforeAll(async () => {
  await pool.query(`insert into organizations (id, slug, legal_name, display_name) values ($1, 'lgpd-parado', 'Org', 'Org'), ($2, 'lgpd-parado-b', 'B', 'B')`, [ORG, OUTRA_ORG]);
});
beforeEach(async () => {
  await pool.query(`delete from event_log where organization_id = $1`, [ORG]);
  await pool.query(`delete from lgpd_requests where organization_id = $1`, [ORG]);
  await pool.query(`delete from tenant_integrations where organization_id in ($1, $2)`, [ORG, OUTRA_ORG]);
  await pool.query(`delete from api_audit_log where action = 'nuvemshop.store_released_to_other_org'`);
});
afterAll(() => pool.end());

describe("pedido de exclusão parado", () => {
  it("volta para a fila uma vez, e o worker apaga o contato", async () => {
    const contato = randomUUID();
    await pool.query(`insert into contacts (id, organization_id, name, source) values ($1, $2, 'Titular', 'nuvemshop')`, [contato, ORG]);
    const id = await pedido({ contato });

    expect(await rodada()).toEqual({ reemitidos: 1, em_revisao: 0, falhas: 0 });
    expect(await rodada()).toEqual({ reemitidos: 0, em_revisao: 0, falhas: 0 });
    const [evento, ...outros] = await eventos(id);
    expect(outros).toEqual([]);
    expect(evento).toMatchObject({
      organization_id: ORG,
      event_type: "lgpd.redact_received",
      status: "pending",
      payload: { request_id: id, organization_id: ORG, scope: "contact", emergency: false, contact_id: contato, external_customer_id: "991" },
    });

    await processLgpdRedact(evento!);
    await pool.query(`update event_log set status = 'done' where id = $1`, [evento!.id]);
    const { rows } = await pool.query(`select is_anonymized from contacts where id = $1`, [contato]);
    expect(rows).toEqual([{ is_anonymized: true }]);
    expect(await rodada()).toEqual({ reemitidos: 0, em_revisao: 0, falhas: 0 });
  });

  it("o da loja inteira volta como da loja inteira", async () => {
    await lojaEm(ORG);
    const id = await pedido({ tipo: "store_redact" });
    expect((await rodada()).reemitidos).toBe(1);
    expect((await eventos(id))[0]!.payload).toMatchObject({ scope: "tenant", emergency: true });
  });

  it("o evento que morreu na fila não segura o pedido", async () => {
    const id = await pedido();
    await rodada();
    await pool.query(`update event_log set status = 'dead' where entity_id = $1`, [id]);
    expect((await rodada(31)).reemitidos).toBe(1);
  });

  it("duas rodadas que se cruzam emitem um evento só", async () => {
    const id = await pedido();
    // A segunda rodada inteira acontece quando a primeira está prestes a emitir.
    let segunda: Awaited<ReturnType<typeof rodada>> | undefined;
    const cruzada = new Proxy(database, {
      get(alvo, chave) {
        if (chave !== "rpc") return Reflect.get(alvo, chave);
        return async (...args: Parameters<typeof database.rpc>) => {
          segunda = await rodada();
          return alvo.rpc(...args);
        };
      },
    });
    const primeira = await rodada(0, cruzada);
    expect(await eventos(id)).toHaveLength(1);
    expect([primeira.reemitidos, segunda?.reemitidos]).toEqual([1, 0]);
  });

  it("e as que começam juntas também", async () => {
    const ids = await Promise.all(Array.from({ length: 5 }, () => pedido()));
    await Promise.all([rodada(), rodada(), rodada()]);
    for (const id of ids) expect(await eventos(id)).toHaveLength(1);
  });

  it("a loja que hoje é de outra empresa: não reemite, e o pedido vai para a revisão", async () => {
    await lojaEm(OUTRA_ORG);
    const id = await pedido({ tipo: "store_redact" });
    expect(await rodada()).toEqual({ reemitidos: 0, em_revisao: 1, falhas: 0 });
    expect(await eventos(id)).toEqual([]);
    expect(await situacao(id)).toEqual({
      status: "pending_review",
      error_message: LOJA_TROCOU_DE_EMPRESA,
      request_payload: { store_id: LOJA, motivo_da_revisao: LOJA_TROCOU_DE_EMPRESA },
    });
  });

  it("a loja que acabou de vir de outra empresa também vai para a revisão", async () => {
    await lojaEm(ORG);
    await pool.query(
      `insert into api_audit_log (organization_id, action, metadata, bypassed_rls) values ($1, 'nuvemshop.store_released_to_other_org', $2::jsonb, true)`,
      [OUTRA_ORG, JSON.stringify({ store_id: LOJA })],
    );
    const id = await pedido({ tipo: "store_redact" });
    expect(await rodada()).toEqual({ reemitidos: 0, em_revisao: 1, falhas: 0 });
    expect(await eventos(id)).toEqual([]);
  });

  it.each<[string, () => Promise<unknown>, object | undefined]>([
    ["a loja não está em empresa nenhuma", async () => undefined, undefined],
    ["a loja está em duas", async () => Promise.all([lojaEm(ORG), lojaEm(OUTRA_ORG)]), undefined],
    ["o pedido não diz a loja", async () => lojaEm(ORG), {}],
  ])("sem confirmar o dono não reemite, conta como falha e deixa o pedido à vista: %s", async (_nome, montar, payload) => {
    await montar();
    const id = await pedido({ tipo: "store_redact", payload });
    expect(await rodada()).toEqual({ reemitidos: 0, em_revisao: 0, falhas: 1 });
    expect(await eventos(id)).toEqual([]);
    expect((await situacao(id)).status).toBe("received");
  });

  it.each<[string, Parameters<typeof pedido>[0]]>([
    ["chegou há menos de 30 minutos", { minutos: 20 }],
    ["é pedido de dados, que espera a aprovação de uma pessoa", { tipo: "data_request" }],
    ["é da loja que trocou de empresa", { tipo: "store_redact", payload: { motivo_da_revisao: LOJA_TROCOU_DE_EMPRESA } }],
    ["já está sendo processado", { status: "processing" }],
    ["foi recusado", { status: "refused" }],
  ])("não mexe no que %s", async (_nome, campos) => {
    const id = await pedido(campos);
    expect(await rodada()).toEqual({ reemitidos: 0, em_revisao: 0, falhas: 0 });
    expect(await eventos(id)).toEqual([]);
  });
});
