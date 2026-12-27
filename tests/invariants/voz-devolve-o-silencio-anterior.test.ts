/**
 * DESLIGAR DEVOLVE O SILÊNCIO QUE JÁ VALIA — contra Postgres de verdade.
 *
 * O atendente que responde pelo chat cala a IA por um prazo (60 min de padrão),
 * menor que o teto de 2 h da ligação. A ponte trocava esse silêncio pelo dela e,
 * ao desligar, zerava: a IA voltava a falar por cima de quem estava atendendo.
 *
 * Arquivo próprio porque `tests/invariants/**` existente é congelado pelo
 * pre-commit; as fixtures são só dele.
 */
import pg from "pg";
import { afterAll, beforeAll, beforeEach, expect, it } from "vitest";

import { despacharEventoWacalls } from "@/lib/wacalls/events-bridge";

import { GOV_AGENT_A, GOV_ORG, GOV_SESSION, seedGov, sql } from "./gov-helpers";

const SESSAO = "cccccccc-2222-4000-8000-0000000000e7";
const CONTATO = "cccccccc-3333-4000-8000-0000000000e7";
const CONVERSA = "cccccccc-4444-4000-8000-0000000000e7";
const UPSTREAM = "wacalls-sessao-do-silencio-anterior";
const TELEFONE = "5511955550007";

const pool = new pg.Pool({
  connectionString: `postgres://postgres:postgres@127.0.0.1:${process.env.TEST_DB_PORT ?? "54329"}/postgres`,
  max: 2,
});
const nada = () => undefined;
const log = { debug: nada, info: nada, warn: nada, error: nada } as unknown as Parameters<
  typeof despacharEventoWacalls
>[3];
const despachar = (ev: Record<string, unknown>) =>
  despacharEventoWacalls(pool, new Map(), JSON.stringify({ sessionId: UPSTREAM, ...ev }), log);

const atender = (id: string) =>
  despachar({ type: "call-status", id, status: "connected", peer: `${TELEFONE}@s.whatsapp.net`, direction: "inbound", startedAt: Date.now() });
const desligar = (id: string) => despachar({ type: "call-ended", id, reason: "user_ended", endedAt: Date.now() });

async function silenciar(prazo: string | null) {
  await pool.query(
    `update public.conversations
        set bot_silenced_until = now() + $2::interval, last_handoff_at = now(),
            last_handoff_reason = case when $2::interval is null then null else 'Atendente respondeu' end
      where id = $1`,
    [CONVERSA, prazo],
  );
}

async function conversa() {
  const { rows } = await pool.query<{ ate: string | null; motivo: string | null; minutos: number | null; metadata: unknown }>(
    `select bot_silenced_until::text as ate, last_handoff_reason as motivo, metadata,
            case when isfinite(bot_silenced_until)
                 then round(extract(epoch from bot_silenced_until - now()) / 60)::int end as minutos
       from public.conversations where id = $1`,
    [CONVERSA],
  );
  return rows[0]!;
}

beforeAll(() => {
  seedGov();
  sql(`
    insert into public.channel_sessions
      (id, organization_id, provider, wacalls_session_id, status, webhook_secret_encrypted)
      values ('${SESSAO}', '${GOV_ORG}', 'wacalls', '${UPSTREAM}', 'WORKING', '\\x00'::bytea)
      on conflict (id) do nothing;
    insert into public.contacts (id, organization_id, display_name, phone_number)
      values ('${CONTATO}', '${GOV_ORG}', 'Contato do silencio', '+${TELEFONE}')
      on conflict (id) do nothing;
    insert into public.conversations (id, organization_id, contact_id, channel_session_id, status)
      values ('${CONVERSA}', '${GOV_ORG}', '${CONTATO}', '${GOV_SESSION}', 'ai_handling')
      on conflict (id) do nothing;
  `);
});

beforeEach(async () => {
  await pool.query(`delete from public.voice_calls where organization_id = $1 and peer_phone = $2`, [GOV_ORG, TELEFONE]);
  await pool.query(`delete from public.messages where conversation_id = $1`, [CONVERSA]);
  await pool.query(`update public.organizations set settings = settings #- '{routing,manual_reply_silence_minutes}' where id = $1`, [GOV_ORG]);
  await pool.query(
    `update public.conversations
        set metadata = '{"outra":"chave"}'::jsonb, bot_silenced_until = null, last_handoff_reason = null,
            last_handoff_at = null, assigned_to_user_id = null, assigned_to_user_name = null,
            assigned_at = null, assignee_kind = null, status = 'ai_handling'
      where id = $1`,
    [CONVERSA],
  );
});

afterAll(async () => {
  await pool.end();
});

it("o silêncio do atendente, menor que o da ligação, volta com o que restava dele", async () => {
  await silenciar("60 minutes");
  const antes = await conversa();

  await atender("silencio-1");
  // O WaCalls repete o evento: o segundo não pode guardar o silêncio da própria ligação.
  await atender("silencio-1");
  expect((await conversa()).minutos).toBe(120);

  await desligar("silencio-1");
  expect(await conversa()).toMatchObject({
    ate: antes.ate,
    // O texto do motivo não é copiado para metadata, então não volta (LGPD).
    motivo: null,
    metadata: { outra: "chave" },
  });
});

it("sem silêncio anterior, ou com ele já vencido, desligar devolve a voz à IA", async () => {
  for (const [id, prazo] of [["silencio-2", null], ["silencio-3", "-5 minutes"]] as const) {
    await silenciar(prazo);
    await atender(id);
    await desligar(id);
    expect(await conversa()).toMatchObject({ ate: null, motivo: null, metadata: { outra: "chave" } });
  }
});

it("a conversa devolvida à IA durante a ligação não volta a ficar calada", async () => {
  await silenciar("60 minutes");
  await atender("silencio-4");
  await pool.query(`update public.conversations set bot_silenced_until = null where id = $1`, [CONVERSA]);
  await desligar("silencio-4");
  expect((await conversa()).ate).toBeNull();
});

it("quem clica em Assumir durante a ligação continua no comando depois de desligar", async () => {
  await atender("silencio-5");
  await pool.query(`select public.fn_conversation_assign($1, $2, $3, 'claim')`, [GOV_ORG, CONVERSA, GOV_AGENT_A]);
  await desligar("silencio-5");
  expect(await conversa()).toMatchObject({ ate: "infinity", metadata: { outra: "chave" } });
});

/** A resposta de gente durante a ligação: ela não grava silêncio, porque o da ligação é maior. */
const responder = (via: string, metadata = "{}") =>
  pool.query(
    `insert into public.messages
       (organization_id, conversation_id, channel_session_id, contact_id, direction, type, body, status, sent_via, sent_at, metadata)
     values ($1, $2, $3, $4, 'outbound', 'text', 'oi', 'sent', $5, now(), $6::jsonb)`,
    [GOV_ORG, CONVERSA, GOV_SESSION, CONTATO, via, metadata],
  );

it.each([
  ["pelo celular, com o prazo padrão da empresa", "external_device", 60],
  ["pelo CRM, com a janela curta", "user", 5],
])("resposta de atendente durante a ligação vale ao desligar: %s", async (_nome, via, minutos) => {
  const id = `silencio-6-${via}`;
  await atender(id);
  await responder(via);
  await desligar(id);
  expect((await conversa()).minutos).toBe(minutos);
});

it("resposta da IA e saudação automática do app durante a ligação não calam a IA", async () => {
  await atender("silencio-7");
  await responder("ai");
  await responder("external_device", '{"resposta_automatica_do_app":true}');
  await desligar("silencio-7");
  expect((await conversa()).ate).toBeNull();
});

it("com outra ligação do contato conectada, só a última a terminar devolve a voz", async () => {
  await atender("silencio-8a");
  await atender("silencio-8b");
  await desligar("silencio-8b");
  expect((await conversa()).minutos).toBe(120);
  await desligar("silencio-8a");
  expect(await conversa()).toMatchObject({ ate: null, metadata: { outra: "chave" } });
});

it.each([
  ["marca que não é objeto", `{"silencio_da_ligacao":"x"}`],
  ["instantes que não são número", `{"silencio_da_ligacao":{"ate":"x","anterior":"y","em":[],"desde":{}}}`],
  ["número fora da faixa de datas", `{"silencio_da_ligacao":{"ate":1,"anterior":1e300,"em":1,"desde":1}}`],
  ["metadata que não é objeto", `["lista"]`],
])("%s não impede o aviso de chamada perdida", async (_nome, metadata) => {
  await pool.query(`update public.conversations set metadata = $2::jsonb where id = $1`, [CONVERSA, metadata]);
  await pool.query(`delete from public.agent_inbox_items where organization_id = $1 and ref_id = $2`, [GOV_ORG, CONTATO]);
  await despachar({ type: "call-status", id: "silencio-9", status: "ringing", peer: `${TELEFONE}@s.whatsapp.net`, direction: "inbound", startedAt: Date.now() });
  await desligar("silencio-9");
  const { rows } = await pool.query(
    `select 1 from public.agent_inbox_items where organization_id = $1 and ref_id = $2 and kind = 'voice_call_missed'`,
    [GOV_ORG, CONTATO],
  );
  expect(rows).toHaveLength(1);
});
