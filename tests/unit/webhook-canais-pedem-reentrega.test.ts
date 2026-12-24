/**
 * Os canais que não são a rota do WhatsApp oficial, com a mesma régua dela: a falha PASSAGEIRA do
 * banco vira 503 (o provedor manda de novo, e entra uma vez só), a DEFINITIVA vira 200 com o
 * motivo no arquivo, e nada do banco nem do cliente sai no corpo da resposta.
 *
 * Rotas, entrada genérica e ingestões são as reais, sobre o banco em memória com o unique de
 * `(organization_id, external_id)`. Os efeitos são espiões: o que se conta é quantas vezes rodam
 * em entrega + reentrega.
 */
import { createHmac } from "node:crypto";

import { beforeEach, describe, expect, it, vi } from "vitest";

import { criarBancoEmMemoria, type BancoEmMemoria } from "../helpers/banco-em-memoria";

const ORG = "org-1";
const CLIENTE = "5511900000003";
const DETALHE = `detalhe interno do banco ${CLIENTE}`;
const SEGREDO = "0a1b2c3d-aa11-4b2c-bbbb-a123b4c5d6e7";
const TOKEN = "token-do-caminho-de-teste";

let banco: BancoEmMemoria;
let seq = 0;
/** Muda o corpo do status a cada caso: o guarda de repetidos do processo lembra os anteriores. */
let caso = 0;
let recusaDaMensagem: Record<string, string> = {};
let recusaDoUpdate: string | null = null;
let recusaDaRpc: Record<string, string> = {};
/** O que o banco devolve ao decifrar o segredo da conexão. */
let segredoGuardado = SEGREDO;
/** A leitura desta tabela que filtra por esta coluna falha com o código. */
let recusaDaLeitura: { tabela: string; coluna: string; codigo: string } | null = null;

vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => banco }));
vi.mock("@/lib/logger", () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } }));
vi.mock("@/lib/audit", () => ({ audit: vi.fn(async () => undefined) }));
vi.mock("@/lib/ai/dispatcher/rate-limit", () => ({ checkRateLimit: async () => ({ allowed: true }) }));
vi.mock("@/lib/channels/meta-social/config", () => ({
  configMetaSocial: async () => ({ instagram: null, messenger: null, verifyToken: "v", segredos: [SEGREDO], appIds: [] }),
}));
vi.mock("@/lib/channels/pos-entrada", () => ({ aplicarEfeitosPosEntrada: vi.fn(async () => undefined) }));
vi.mock("@/lib/channels/marcar-conversa", () => ({ marcarConversaComMensagem: vi.fn(async () => undefined) }));
vi.mock("@/lib/escalacao/atendimento-manual", () => ({ pausarIaPorAtendimentoManual: vi.fn(async () => undefined) }));
vi.mock("@/lib/plataformas-de-anuncio/google/atribuicao", () => ({
  extrairEEstamparAtribuicaoGoogle: vi.fn(async () => undefined),
}));
vi.mock("@/lib/env", async (importOriginal) => {
  const original = await importOriginal<{ env: Record<string, unknown> }>();
  return { ...original, env: { ...original.env, UPSTASH_REDIS_REST_URL: "", UPSTASH_REDIS_REST_TOKEN: "" } };
});

import { processarEntradaDoCanal } from "@/app/api/v1/webhooks/_entrada-do-canal";
import { POST as POST_DA_INSTALACAO } from "@/app/api/v1/webhooks/canal-da-instalacao/route";
import { POST as POST_DO_CANAL } from "@/app/api/v1/webhooks/channel/[token]/route";
import { POST as POST_SOCIAL } from "@/app/api/v1/webhooks/meta-social/route";
import {
  CHANNEL_PROVIDER_META_SOCIAL,
  CHANNEL_PROVIDER_SOCIAL,
  CHANNEL_PROVIDER_UAZAPI,
  CHANNEL_PROVIDER_ZERNIO,
} from "@/lib/channels/capabilities";
import { marcarConversaComMensagem } from "@/lib/channels/marcar-conversa";
import { aplicarEfeitosPosEntrada } from "@/lib/channels/pos-entrada";
import { logger } from "@/lib/logger";

function novoBanco(): BancoEmMemoria {
  const rpc = (nome: string, id: string) => () =>
    recusaDaRpc[nome] ? { error: { message: DETALHE, code: recusaDaRpc[nome] } } : { data: id };
  const sessao = { organization_id: ORG, display_name: "Comercial", webhook_secret_encrypted: "cifrado", archived_at: null, metadata: {} };
  const b: BancoEmMemoria = criarBancoEmMemoria(
    {
      channel_sessions: [
        { ...sessao, id: "sess-ua", provider: CHANNEL_PROVIDER_UAZAPI, phone_number: "+553599990000", webhook_path_token: TOKEN },
        { ...sessao, id: "sess-ze", provider: CHANNEL_PROVIDER_ZERNIO, zernio_account_id: "acc_1" },
        { ...sessao, id: "sess-so", provider: CHANNEL_PROVIDER_SOCIAL, zernio_account_id: "acc_1" },
        {
          ...sessao, id: "sess-ig", provider: CHANNEL_PROVIDER_META_SOCIAL,
          meta_social_platform: "instagram", meta_social_account_id: "IG-A", meta_social_token_encrypted: null,
        },
      ],
      contacts: [],
      conversations: [],
      messages: [],
      webhook_events_log: [],
      platform_config: [],
    },
    {
      rpc: {
        fn_decrypt_oauth: rpc("fn_decrypt_oauth", segredoGuardado),
        fn_upsert_wa_contact: rpc("fn_upsert_wa_contact", "contato-1"),
        fn_upsert_wa_conversation: rpc("fn_upsert_wa_conversation", "conversa-1"),
        fn_meta_social_registrar_comentario: rpc("fn_meta_social_registrar_comentario", "comentario-1"),
      },
      aoEscrever: {
        webhook_events_log: (modo, linhas) => {
          if (modo === "insert") for (const l of linhas) l["id"] = `log-${++seq}`;
          return null;
        },
        contacts: (modo, linhas) => {
          if (modo === "insert") for (const l of linhas) l["id"] = `contato-${++seq}`;
          return null;
        },
        messages: (modo, linhas) => {
          if (modo === "update") return recusaDoUpdate ? { code: recusaDoUpdate, message: DETALHE } : null;
          for (const l of linhas) {
            const codigo = recusaDaMensagem[String(l["external_id"])];
            if (codigo) return { code: codigo, message: DETALHE };
            if (b.tabelas["messages"]!.some((m) => m["external_id"] === l["external_id"])) {
              return { code: "23505", message: "duplicate key" };
            }
            l["id"] = `msg-${++seq}`;
          }
          return null;
        },
      },
    },
  );
  const from = b.from.bind(b);
  b.from = ((tabela: string) => {
    const q = from(tabela);
    // `not(status, in, (read))` é o mesmo que `neq(status, read)`, que o dublê já sabe.
    const not = q.not.bind(q) as (c: string, op: string, v: unknown) => typeof q;
    (q as { not: unknown }).not = (coluna: string, op: string, v: unknown) =>
      op === "in" && v === "(read)" ? q.neq(coluna, "read") : not(coluna, op, v);
    const recusa = recusaDaLeitura;
    (q as unknown as { abortSignal: unknown }).abortSignal = () => q;
    if (!recusa || recusa.tabela !== tabela) return q;
    const eq = q.eq.bind(q);
    q.eq = (coluna: string, valor: unknown) => {
      if (coluna === recusa.coluna) {
        const falha = Promise.resolve({ data: null, error: { code: recusa.codigo, message: DETALHE } });
        q.then = falha.then.bind(falha) as typeof q.then;
      }
      return eq(coluna, valor);
    };
    return q;
  }) as BancoEmMemoria["from"];
  return b;
}

function bancoSao() {
  recusaDaMensagem = {};
  recusaDaRpc = {};
  recusaDoUpdate = null;
  recusaDaLeitura = null;
}

async function ler(res: Response) {
  const cru = await res.text();
  // Vale para TODA resposta deste arquivo: nada do banco nem do cliente sai pelo corpo.
  expect(cru).not.toContain("detalhe interno");
  expect(cru).not.toContain(CLIENTE);
  return { status: res.status, corpo: cru };
}

const assinar = (corpo: string) => createHmac("sha256", SEGREDO).update(corpo, "utf8").digest("hex");

async function entregar(provider: string, corpo: string) {
  const s = banco.tabelas["channel_sessions"]!.find((l) => l["provider"] === provider)!;
  return ler(
    await processarEntradaDoCanal(banco as never, {
      sessao: {
        id: s["id"] as string,
        organization_id: ORG,
        provider,
        display_name: "Comercial",
        phone_number: (s["phone_number"] as string) ?? null,
        session_ref: "acc_1",
      },
      rawBody: corpo,
      headers: new Headers({ "x-zernio-signature": assinar(corpo) }),
      secret: SEGREDO,
      requestId: "req-1",
    }),
  );
}

async function entregarSocial(corpo: string) {
  return ler(
    await POST_SOCIAL(
      new Request("http://x/api/v1/webhooks/meta-social", {
        method: "POST",
        body: corpo,
        headers: { "x-hub-signature-256": `sha256=${assinar(corpo)}` },
      }) as never,
    ),
  );
}

const uazapi = (id = "3EB0A", chat: string | null = `${CLIENTE}@s.whatsapp.net`) =>
  JSON.stringify({
    EventType: "messages",
    BaseUrl: "https://empresa.uazapi.com",
    instanceName: "comercial",
    owner: "553599990000",
    token: SEGREDO,
    chat: { wa_chatid: chat },
    message: {
      messageid: id, chatid: chat, isGroup: false, fromMe: false, wasSentByApi: false,
      messageType: "Conversation", messageTimestamp: 1_789_500_000_000, text: "oi",
    },
  });
const uazapiStatus = (state: string) =>
  JSON.stringify({
    EventType: "messages_update", BaseUrl: "https://empresa.uazapi.com", instanceName: "comercial",
    owner: "553599990000", state, type: "ReadReceipt", event: { MessageIDs: ["3EB0S"], Chat: `chat-${caso}` },
  });
const zernio = (id = "wamid.Z") =>
  JSON.stringify({
    id: "evt_1", event: "message.received", account: { id: "acc_1" },
    message: {
      id: "m_1", conversationId: "thread-1", platform: "whatsapp", platformMessageId: id, direction: "incoming",
      text: "oi", attachments: [], sender: { phoneNumber: `+${CLIENTE}`, name: "Cliente" }, sentAt: "2026-08-08T01:00:00.000Z",
    },
  });
const direct = (...mids: string[]) =>
  JSON.stringify({
    object: "instagram",
    entry: [
      {
        id: "IG-A",
        messaging: mids.map((mid) => ({
          sender: { id: "IGSID" }, recipient: { id: "IG-A" }, timestamp: 1, message: { mid, text: "oi" },
        })),
      },
    ],
  });

const gravadas = () => banco.tabelas["messages"]!.map((m) => m["external_id"]);
const arquivadas = () => banco.tabelas["webhook_events_log"]!;
const vezes = (f: unknown) => vi.mocked(f as () => void).mock.calls.length;

beforeEach(() => {
  vi.clearAllMocks();
  caso += 1;
  bancoSao();
  segredoGuardado = SEGREDO;
  banco = novoBanco();
});

const CANAIS = [
  ["uazapi", CHANNEL_PROVIDER_UAZAPI, uazapi("ID-1"), "uazapi_ingest_insert_failed"],
  ["zernio", CHANNEL_PROVIDER_ZERNIO, zernio("ID-1"), "zernio_ingest_insert_failed"],
] as const;

describe.each(CANAIS)("mensagem recebida: %s", (_nome, provider, corpo, etapaDoInsert) => {
  const QUEBRAS = [
    ["contato", (c: string) => (recusaDaRpc = { fn_upsert_wa_contact: c }), "contato_nao_resolvido"],
    ["conversa", (c: string) => (recusaDaRpc = { fn_upsert_wa_conversation: c }), "conversa_nao_resolvida"],
    ["mensagem", (c: string) => (recusaDaMensagem = { "ID-1": c }), etapaDoInsert],
  ] as const;

  it.each(QUEBRAS)("passageira em %s: 503, arquivo em erro, e a reentrega grava uma vez só", async (_n, quebrar, etapa) => {
    quebrar("57014");
    expect((await entregar(provider, corpo)).status).toBe(503);
    expect(gravadas()).toEqual([]);
    expect(vezes(aplicarEfeitosPosEntrada)).toBe(0);
    expect(arquivadas()).toEqual([
      expect.objectContaining({ status: "error", error_message: expect.stringContaining(`${etapa}: 57014`) }),
    ]);

    bancoSao();
    expect((await entregar(provider, corpo)).status).toBe(200);
    const terceira = await entregar(provider, corpo);
    expect(terceira.corpo).toContain("duplicate");
    expect(gravadas()).toEqual(["ID-1"]);
    expect(vezes(aplicarEfeitosPosEntrada)).toBe(1);
    expect(vezes(marcarConversaComMensagem)).toBe(1);
  });

  it.each(QUEBRAS)("definitiva em %s: 200, com o motivo só no arquivo", async (_n, quebrar, etapa) => {
    quebrar("P0001");
    const r = await entregar(provider, corpo);
    expect(r.status).toBe(200);
    expect(JSON.parse(r.corpo)).toEqual({ data: { status: "ignored", reason: "mensagem_nao_gravada" } });
    expect(arquivadas()).toEqual([
      expect.objectContaining({ status: "error", error_message: expect.stringContaining(`${etapa}: P0001`) }),
    ]);
  });
});

describe("uazapi: o que não muda e o que sobra", () => {
  it("evento sem identidade utilizável segue 200 ignorado, com o arquivo processado", async () => {
    const r = await entregar(CHANNEL_PROVIDER_UAZAPI, uazapi("ID-1", "abc@desconhecido"));
    expect(r.status).toBe(200);
    expect(r.corpo).toContain("ignored");
    expect(arquivadas()[0]).toMatchObject({ status: "processed" });
  });

  it.each([
    ["corpo ilegível", "{isto não é json", 200],
    ["evento sem token e de outro número", JSON.stringify({ EventType: "connection", owner: "551100001111", lixo: "SEGREDO-ALHEIO" }), 200],
    ["evento sem token nem número", JSON.stringify({ EventType: "groups", lixo: "SEGREDO-ALHEIO" }), 200],
  ])("sem prova de posse (%s): fica o fato, sem o corpo", async (_n, corpo) => {
    await entregar(CHANNEL_PROVIDER_UAZAPI, corpo);
    expect(arquivadas()).toHaveLength(1);
    const linha = JSON.stringify(arquivadas()[0]);
    expect(linha).not.toContain("SEGREDO-ALHEIO");
    expect(linha).not.toContain("isto não é json");
    expect(linha).toContain("sem prova de posse da conexão");
  });

  it("controle: com o número da conexão ou com o token, o corpo fica", async () => {
    await entregar(CHANNEL_PROVIDER_UAZAPI, uazapiStatus("Delivered"));
    await entregar(CHANNEL_PROVIDER_UAZAPI, uazapi("ID-9"));
    for (const l of arquivadas()) expect(String(l["raw_body"])).toContain("comercial");
  });

  it("id repetido e a leitura da linha que já existe falha: 503, e não `duplicate`", async () => {
    // Número A escreve para o B da mesma organização: o MESMO id nas duas conexões (D-130).
    banco.tabelas["messages"]!.push({ id: "m0", organization_id: ORG, external_id: "ID-1", channel_session_id: "outra" });
    recusaDaLeitura = { tabela: "messages", coluna: "external_id", codigo: "57014" };
    expect((await entregar(CHANNEL_PROVIDER_UAZAPI, uazapi("ID-1"))).status).toBe(503);

    bancoSao();
    expect((await entregar(CHANNEL_PROVIDER_UAZAPI, uazapi("ID-1"))).status).toBe(200);
    expect(gravadas()).toEqual(["ID-1", "ID-1~sess-ua"]);
  });

  describe("status da mensagem", () => {
    const saida = () => banco.tabelas["messages"]!.find((m) => m["external_id"] === "3EB0S")!["status"];
    beforeEach(() => {
      banco.tabelas["messages"]!.push({ id: "s1", organization_id: ORG, external_id: "3EB0S", status: "sent" });
    });

    it("passageira: 503, e a reentrega do MESMO corpo aplica", async () => {
      recusaDoUpdate = "57014";
      expect((await entregar(CHANNEL_PROVIDER_UAZAPI, uazapiStatus("Delivered"))).status).toBe(503);
      expect(arquivadas()[0]).toMatchObject({ status: "error" });
      bancoSao();
      expect((await entregar(CHANNEL_PROVIDER_UAZAPI, uazapiStatus("Delivered"))).status).toBe(200);
      expect(saida()).toBe("delivered");
    });

    it("a reentrega de `entregue` que chega depois de `lida` não volta o tique", async () => {
      recusaDoUpdate = "57014";
      expect((await entregar(CHANNEL_PROVIDER_UAZAPI, uazapiStatus("Delivered"))).status).toBe(503);
      bancoSao();
      await entregar(CHANNEL_PROVIDER_UAZAPI, uazapiStatus("Read"));
      expect((await entregar(CHANNEL_PROVIDER_UAZAPI, uazapiStatus("Delivered"))).status).toBe(200);
      expect(saida()).toBe("read");
    });

    it("definitiva: 200, com o motivo no arquivo", async () => {
      recusaDoUpdate = "42501";
      expect((await entregar(CHANNEL_PROVIDER_UAZAPI, uazapiStatus("Delivered"))).status).toBe(200);
      expect(arquivadas()[0]).toMatchObject({ status: "error", error_message: expect.stringContaining("42501") });
    });
  });
});

describe("zernio: a conversa que o provedor já conhece", () => {
  it("falha passageira ao procurá-la pede reentrega, em vez de seguir como conversa nova", async () => {
    recusaDaLeitura = { tabela: "conversations", coluna: "provider_conversation_id", codigo: "57014" };
    expect((await entregar(CHANNEL_PROVIDER_ZERNIO, zernio())).status).toBe(503);
    expect(gravadas()).toEqual([]);
  });
});

describe("Instagram e Messenger direto (webhooks/meta-social)", () => {
  it("passageira: 503 só pelo que faltou, e a reentrega não duplica", async () => {
    recusaDaMensagem = { "mid-2": "57014" };
    expect((await entregarSocial(direct("mid-1", "mid-2", "mid-3"))).status).toBe(503);
    expect(gravadas()).toEqual(["mid-1", "mid-3"]);

    bancoSao();
    expect((await entregarSocial(direct("mid-1", "mid-2", "mid-3"))).status).toBe(200);
    expect(gravadas()).toEqual(["mid-1", "mid-3", "mid-2"]);
    expect(vezes(aplicarEfeitosPosEntrada)).toBe(3);
  });

  it.each([
    ["conversa", () => (recusaDaRpc = { fn_upsert_wa_conversation: "57014" })],
    ["conexão", () => (recusaDaLeitura = { tabela: "channel_sessions", coluna: "meta_social_account_id", codigo: "42703" })],
  ] as const)("falha ao resolver a %s pede reentrega", async (_n, quebrar) => {
    quebrar();
    expect((await entregarSocial(direct("mid-1"))).status).toBe(503);
    expect(gravadas()).toEqual([]);
  });

  it("definitiva: 200, com o motivo no log, e as outras do lote entram", async () => {
    recusaDaMensagem = { "mid-1": "P0001" };
    const r = await entregarSocial(direct("mid-1", "mid-2"));
    expect(r.status).toBe(200);
    expect(JSON.parse(r.corpo)).toMatchObject({ outcomes: ["failed", "ingested"] });
    expect(gravadas()).toEqual(["mid-2"]);
    expect(vi.mocked(logger.error)).toHaveBeenCalledWith(
      expect.stringContaining("meta-social"),
      expect.objectContaining({ detalhe: expect.stringContaining("P0001"), transitoria: false }),
    );
  });

  it.each([
    ["passageira", "57014", 503],
    ["definitiva", "P0001", 200],
  ])("comentário, falha %s (%s): %i", async (_n, codigo, status) => {
    recusaDaRpc = { fn_meta_social_registrar_comentario: codigo };
    const corpo = JSON.stringify({
      object: "instagram",
      entry: [{ id: "IG-A", time: 1, changes: [{ field: "comments", value: { id: "c1", text: "oi", from: { id: "X" } } }] }],
    });
    expect((await entregarSocial(corpo)).status).toBe(status);
  });
});

describe("entrada genérica", () => {
  const porToken = async (token: string) =>
    ler(
      await POST_DO_CANAL(
        new Request(`http://x/api/v1/webhooks/channel/${token}`, { method: "POST", body: uazapi() }) as never,
        { params: Promise.resolve({ token }) },
      ),
    );

  it("a leitura da conexão falhou: 503, e não 404", async () => {
    recusaDaLeitura = { tabela: "channel_sessions", coluna: "webhook_path_token", codigo: "57014" };
    expect((await porToken(TOKEN)).status).toBe(503);
  });

  it("token que não existe continua 404, e o certo entra", async () => {
    expect((await porToken("token-que-nao-existe")).status).toBe(404);
    expect((await porToken(TOKEN)).status).toBe(200);
    expect(gravadas()).toEqual(["3EB0A"]);
  });

  it("o banco oscila ao decifrar o segredo: 503, e a reentrega grava a mensagem", async () => {
    recusaDaRpc = { fn_decrypt_oauth: "57014" };
    expect((await porToken(TOKEN)).status).toBe(503);
    expect(gravadas()).toEqual([]);

    bancoSao();
    expect((await porToken(TOKEN)).status).toBe(200);
    expect(gravadas()).toEqual(["3EB0A"]);
  });

  it("entrada da instalação: o banco oscila ao ler o segredo e a rota pede a reentrega, em vez de 404", async () => {
    const chamar = async () => {
      const corpo = zernio();
      return ler(
        await POST_DA_INSTALACAO(
          new Request("http://x/api/v1/webhooks/canal-da-instalacao", {
            method: "POST", body: corpo, headers: { "x-zernio-signature": assinar(corpo) },
          }) as never,
        ),
      );
    };
    recusaDaLeitura = { tabela: "platform_config", coluna: "chave", codigo: "57014" };
    expect((await chamar()).status).toBe(500);
    bancoSao();
    expect((await chamar()).status).toBe(404); // sem webhook registrado, continua não existindo
  });

  it("segredo que não abre (39000) ou que é outro: continua 401", async () => {
    recusaDaRpc = { fn_decrypt_oauth: "39000" };
    expect((await porToken(TOKEN)).status).toBe(401);
    bancoSao();
    segredoGuardado = "outro-segredo";
    banco = novoBanco();
    expect((await porToken(TOKEN)).status).toBe(401);
    expect(gravadas()).toEqual([]);
  });

  it("falha ao conferir de quem é o evento: 503, com o arquivo em erro", async () => {
    recusaDaLeitura = { tabela: "channel_sessions", coluna: "id", codigo: "57014" };
    expect((await entregar(CHANNEL_PROVIDER_ZERNIO, zernio())).status).toBe(503);
    expect(arquivadas()[0]).toMatchObject({ status: "error" });
  });

  it("exceção inesperada: 503 com texto fixo; o detalhe fica no arquivo e no log", async () => {
    vi.mocked(marcarConversaComMensagem).mockRejectedValueOnce(new Error(DETALHE));
    expect((await entregar(CHANNEL_PROVIDER_UAZAPI, uazapi())).status).toBe(503);
    expect(arquivadas()[0]).toMatchObject({ status: "error", error_message: `transitoria: ${DETALHE}` });
    expect(vi.mocked(logger.error)).toHaveBeenCalledWith(
      "[webhook-canal] entrega não processada",
      expect.objectContaining({ detalhe: `transitoria: ${DETALHE}` }),
    );
  });
});

describe("tamanho do corpo na rota por token (UAZAPI)", () => {
  const mandar = async (corpo: string) =>
    (
      await POST_DO_CANAL(
        new Request(`http://x/api/v1/webhooks/channel/${TOKEN}`, { method: "POST", body: corpo }) as never,
        { params: Promise.resolve({ token: TOKEN }) },
      )
    ).status;

  it("lote de 9 MB é recebido; acima de 10 MB é 413 e nada é arquivado", async () => {
    const grande = JSON.parse(uazapi("3EB0G")) as Record<string, unknown>;
    expect(await mandar(JSON.stringify({ ...grande, folga: "x".repeat(9 * 1024 * 1024) }))).toBe(200);
    const antes = arquivadas().length;
    expect(await mandar(JSON.stringify({ ...grande, folga: "x".repeat(10 * 1024 * 1024) }))).toBe(413);
    expect(arquivadas()).toHaveLength(antes);
  });
});
