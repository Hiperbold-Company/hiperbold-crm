/**
 * RESPONDER/PERGUNTAR da equipe pelo WhatsApp, com o banco oscilando na hora de gravar a resposta
 * do caso: TODA rota por onde a mensagem entra devolve 5xx (o provedor reentrega), nenhum `catch`
 * no caminho a transforma em 200, e a reentrega usa a mesma chave.
 *
 * Rotas e ingestões são as reais, sobre o banco em memória.
 */
import { createHmac } from "node:crypto";

import { beforeEach, describe, expect, it, vi } from "vitest";

// A rota global do WAHA vem fechada (410, D-108).
vi.hoisted(() => {
  process.env.WAHA_GLOBAL_WEBHOOK_ENABLED = "true";
  process.env.DATAFY_ENABLED = "true";
});

import { criarBancoEmMemoria, type BancoEmMemoria } from "../helpers/banco-em-memoria";

const ORG = "org-1";
const EQUIPE = "5531992220002";
const COMANDO = "RESPONDER 02920000-5555-4000-8000-000000000001 Pode autorizar";
const SEGREDO = "whsec_segredo-de-teste-0001";
const TOKEN = "token-do-caminho-";

let banco: BancoEmMemoria;
/** Código com que o RPC da resposta falha; `null` = banco são. */
let recusa: string | null = null;
let chaves: string[] = [];

vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => banco }));
vi.mock("@/lib/logger", () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } }));
vi.mock("@/lib/audit", () => ({ audit: vi.fn(async () => undefined) }));
vi.mock("@/lib/channels/meta/app", () => ({
  appDaMeta: async () => ({ appSecret: "whsec_segredo-de-teste-0001", verifyToken: "v" }),
}));
vi.mock("@/lib/channels/graph-parceiro/session", () => ({
  graphPartnerRefsDaSessao: vi.fn(async () => ({ phoneNumberId: "PN", wabaId: "WABA" })),
}));
vi.mock("@/lib/waha/webhook-auth", () => ({
  authenticateWahaWebhook: () => ({ ok: true, signatureVerified: true }),
}));
vi.mock("@/lib/channels/zernio/webhook-da-instalacao", () => ({
  segredoDoWebhookDaInstalacao: async () => "whsec_segredo-de-teste-0001",
}));
// A confirmação ao número da equipe é envio, fora do que se mede aqui.
vi.mock("@/lib/escalacao/aviso-ao-suporte.handler", () => ({
  criarTransporteDoAviso: async () => ({ configurado: async () => false }),
}));

import { POST as POST_DA_INSTALACAO } from "@/app/api/v1/webhooks/canal-da-instalacao/route";
import { POST as POST_DO_CANAL } from "@/app/api/v1/webhooks/channel/[token]/route";
import { POST as POST_META } from "@/app/api/v1/webhooks/meta/[token]/route";
import { POST as POST_WAHA } from "@/app/api/v1/webhooks/waha/[token]/route";
import { POST as POST_WAHA_GLOBAL } from "@/app/api/v1/webhooks/waha/route";
import { CHANNEL_PROVIDER_DATAFY, CHANNEL_PROVIDER_META, CHANNEL_PROVIDER_ZERNIO } from "@/lib/channels/capabilities";
import { limparCacheDoNumeroInterno } from "@/lib/escalacao/numero-interno-de-aviso";
import { limparMemoriaDeSessoes } from "@/lib/waha/sessao-do-webhook";

const hmac = (corpo: string) => createHmac("sha256", SEGREDO).update(corpo, "utf8").digest("hex");
const pedido = (corpo: string, headers: Record<string, string>) =>
  new Request("http://x/api/v1/webhooks", { method: "POST", body: corpo, headers }) as never;
const ctx = (sessao: string) => ({ params: Promise.resolve({ token: TOKEN + sessao }) });

const daMeta = JSON.stringify({
  object: "whatsapp_business_account",
  entry: [{
    id: "WABA",
    changes: [{
      field: "messages",
      value: {
        messaging_product: "whatsapp",
        metadata: { display_phone_number: "5511300000000", phone_number_id: "PN" },
        messages: [{ from: EQUIPE, id: "wamid.CMD", timestamp: "1700000000", type: "text", text: { body: COMANDO } }],
      },
    }],
  }],
});
const daZernio = JSON.stringify({
  id: "evt_1", event: "message.received", account: { id: "acc_1" },
  message: {
    id: "m_1", conversationId: "thread-1", platform: "whatsapp", platformMessageId: "wamid.CMD", direction: "incoming",
    text: COMANDO, attachments: [], sender: { phoneNumber: `+${EQUIPE}`, name: "Equipe" }, sentAt: "2026-08-08T01:00:00.000Z",
  },
});
const doWaha = JSON.stringify({
  event: "message", session: "default",
  payload: { id: `false_${EQUIPE}@c.us_CMD`, from: `${EQUIPE}@c.us`, fromMe: false, body: COMANDO, timestamp: 1_760_000_000 },
});

const ROTAS: Array<[string, string, () => Promise<Response>]> = [
  ["meta/[token]", "meta", () =>
    POST_META(pedido(daMeta, { "x-hub-signature-256": `sha256=${hmac(daMeta)}` }), ctx("meta"))],
  ["channel/[token], canal por conta", "zernio", () =>
    POST_DO_CANAL(pedido(daZernio, { "x-zernio-signature": hmac(daZernio) }), ctx("zernio"))],
  ["channel/[token], canal parceiro", "datafy", () => {
    const ts = String(Math.floor(Date.now() / 1000));
    return POST_DO_CANAL(
      pedido(daMeta, { "x-datafy-signature-256": `sha256=${hmac(`${ts}.${daMeta}`)}`, "x-datafy-timestamp": ts }),
      ctx("datafy"),
    );
  }],
  ["canal-da-instalacao", "zernio", () =>
    POST_DA_INSTALACAO(pedido(daZernio, { "x-zernio-signature": hmac(daZernio) }))],
  ["waha/[token]", "waha", () => POST_WAHA(pedido(doWaha, {}), ctx("waha"))],
  ["waha (global)", "waha", () => POST_WAHA_GLOBAL(pedido(doWaha, {}))],
];

function novoBanco(sessaoDosAvisos: string): BancoEmMemoria {
  const sessao = (id: string, provider: string, extra: Record<string, unknown> = {}) => ({
    id, provider, organization_id: ORG, display_name: "Avisos", phone_number: "+5511300000000",
    webhook_path_token: TOKEN + id, webhook_secret_encrypted: "\\xcifrado", archived_at: null, status: "WORKING", metadata: {}, ...extra,
  });
  return criarBancoEmMemoria(
    {
      channel_sessions: [
        sessao("meta", CHANNEL_PROVIDER_META, { meta_phone_number_id: "PN", meta_waba_id: "WABA" }),
        sessao("zernio", CHANNEL_PROVIDER_ZERNIO, { zernio_account_id: "acc_1", zernio_credencial_da_instalacao: true }),
        sessao("datafy", CHANNEL_PROVIDER_DATAFY),
        sessao("waha", "waha", { waha_session_name: "default", is_warmup_complete: true }),
      ],
      config_aviso_de_caso: [{
        organization_id: ORG, telefone_destino: `+${EQUIPE}`, destino_jid: null,
        ligado: true, resposta_whatsapp_habilitada: true, channel_session_id: sessaoDosAvisos, destino_modo: "fixo",
      }],
      contacts: [], conversations: [], messages: [], webhook_events_log: [],
    },
    {
      rpc: {
        fn_decrypt_oauth: () => ({ data: SEGREDO }),
        fn_contar_mensagem_ignorada: () => ({ data: null }),
        fn_responder_caso_por_whatsapp: (args: Record<string, unknown>) => {
          chaves.push(String(args["p_message_key"]));
          return recusa ? { error: { code: recusa, message: "banco fora" } } : { data: "accepted" };
        },
      },
    },
  );
}

beforeEach(() => {
  recusa = null;
  chaves = [];
  limparCacheDoNumeroInterno();
  limparMemoriaDeSessoes();
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});

describe.each(ROTAS)("%s", (_rota, sessao, entregar) => {
  it("falha passageira sai como 5xx, e a reentrega grava com a mesma chave", async () => {
    banco = novoBanco(sessao);
    recusa = "57014";
    expect((await entregar()).status).toBe(503);
    expect(chaves).toHaveLength(1);

    recusa = null;
    expect((await entregar()).status).toBe(200);
    expect(chaves).toEqual([chaves[0], chaves[0]]);
    // O número da equipe não vira atendimento em nenhuma das duas.
    expect(banco.tabelas["messages"]).toEqual([]);
    expect(banco.tabelas["conversations"]).toEqual([]);
  });

  it("falha definitiva continua 200: reentregar não resolveria", async () => {
    banco = novoBanco(sessao);
    recusa = "22023";
    expect((await entregar()).status).toBe(200);
    expect(chaves).toHaveLength(1);
  });
});
