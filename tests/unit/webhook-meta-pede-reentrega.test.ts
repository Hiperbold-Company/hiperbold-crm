/**
 * O webhook do WhatsApp oficial não responde 200 para a mensagem que não gravou
 * (porte do #6100 do upstream).
 *
 * O 200 diz à Meta "guardei", e ela não manda de novo:
 *   - falha PASSAGEIRA do banco → 503, e a reentrega grava a mensagem uma vez só, com os
 *     efeitos (IA, automação, contador) uma vez só;
 *   - falha DEFINITIVA, corpo fora do contrato, conexão que não existe → 200, sem reentrega;
 *   - eco e contato do app seguem a mesma régua; status e lote do histórico, a política de antes.
 *
 * Rota, ingestão e leitura da sessão são as reais, sobre o banco em memória com o unique de
 * `(organization_id, external_id)`. Os efeitos são espiões: o que se conta é quantas vezes cada
 * um roda em entrega + reentrega.
 */
import { createHmac } from "node:crypto";

import { beforeEach, describe, expect, it, vi } from "vitest";

import { criarBancoEmMemoria, type BancoEmMemoria } from "../helpers/banco-em-memoria";

const ORG = "org-1";
const SESSAO = "sess-1";
const TOKEN = "token-do-webhook-de-teste";
const APP_SECRET = "segredo-do-app";
const CLIENTE = "5511900000003";
const DETALHE = "detalhe interno do banco 5511900000003";

let banco: BancoEmMemoria;
let seq = 0;
/** Código com que o INSERT desta mensagem falha (some = banco são). */
let recusaDaMensagem: Record<string, string> = {};
/** Código com que esta RPC falha; `null` = volta sem id e sem erro. */
let recusaDaRpc: Record<string, string | null> = {};
/** A leitura de `channel_sessions` que filtra por esta coluna falha com o código. */
let recusaDaSessao: { coluna: string; codigo: string } | null = null;

vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => banco }));
vi.mock("@/lib/logger", () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } }));
vi.mock("@/lib/audit", () => ({ audit: vi.fn(async () => undefined) }));
vi.mock("@/lib/channels/meta/app", () => ({
  appDaMeta: async () => ({ appSecret: "segredo-do-app", verifyToken: "v" }),
}));
vi.mock("@/lib/channels/pos-entrada", () => ({ aplicarEfeitosPosEntrada: vi.fn(async () => undefined) }));
vi.mock("@/lib/channels/marcar-conversa", () => ({ marcarConversaComMensagem: vi.fn(async () => undefined) }));
vi.mock("@/lib/escalacao/atendimento-manual", () => ({ pausarIaPorAtendimentoManual: vi.fn(async () => undefined) }));
vi.mock("@/lib/messaging/falha-de-entrega", () => ({
  emitirFalhaDeEntrega: vi.fn(async () => undefined),
  telefoneDoEmbed: () => null,
}));
vi.mock("@/lib/channels/graph-parceiro/session", () => ({
  graphPartnerRefsDaSessao: vi.fn(async () => ({ phoneNumberId: "PN", wabaId: "WABA" })),
}));

import { processarEntradaDoCanal } from "@/app/api/v1/webhooks/_entrada-do-canal";
import { POST } from "@/app/api/v1/webhooks/meta/[token]/route";
import { CHANNEL_PROVIDER_DATAFY, CHANNEL_PROVIDER_META } from "@/lib/channels/capabilities";
import { marcarConversaComMensagem } from "@/lib/channels/marcar-conversa";
import { aplicarEfeitosPosEntrada } from "@/lib/channels/pos-entrada";
import { limparCacheDoNumeroInterno } from "@/lib/escalacao/numero-interno-de-aviso";
import { pausarIaPorAtendimentoManual } from "@/lib/escalacao/atendimento-manual";
import { emitirFalhaDeEntrega } from "@/lib/messaging/falha-de-entrega";

function novoBanco(): BancoEmMemoria {
  const rpc = (nome: string, id: string) => () =>
    nome in recusaDaRpc
      ? recusaDaRpc[nome] === null
        ? { data: null }
        : { error: { message: DETALHE, code: recusaDaRpc[nome] } }
      : { data: id };
  const b: BancoEmMemoria = criarBancoEmMemoria(
    {
      channel_sessions: [
        {
          id: SESSAO,
          organization_id: ORG,
          provider: CHANNEL_PROVIDER_META,
          webhook_path_token: TOKEN,
          meta_phone_number_id: "PN",
          meta_waba_id: "WABA",
          phone_number: "+5511300000000",
          archived_at: null,
        },
      ],
      messages: [],
      webhook_events_log: [],
      meta_historico_lotes: [],
    },
    {
      rpc: {
        fn_upsert_wa_contact: rpc("fn_upsert_wa_contact", "contato-1"),
        fn_upsert_wa_conversation: rpc("fn_upsert_wa_conversation", "conversa-1"),
        fn_titular_apagado_a_pedido: () => ({ data: false }),
        fn_responder_caso_por_whatsapp: rpc("fn_responder_caso_por_whatsapp", "duplicate"),
      },
      aoEscrever: {
        webhook_events_log: (modo, linhas) => {
          if (modo === "insert") for (const l of linhas) l["id"] = `log-${++seq}`;
          return null;
        },
        messages: (modo, linhas) => {
          if (modo !== "insert") return null;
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
    if (tabela !== "channel_sessions" || !recusaDaSessao) return q;
    const { coluna: alvo, codigo } = recusaDaSessao;
    const eq = q.eq.bind(q);
    q.eq = (coluna: string, valor: unknown) => {
      if (coluna === alvo) {
        const falha = Promise.resolve({ data: null, error: { code: codigo, message: DETALHE } });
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
  recusaDaSessao = null;
}

const texto = (id: string) => ({ from: CLIENTE, id, timestamp: "1700000000", type: "text", text: { body: "oi" } });
const change = (field: string, conteudo: Record<string, unknown>, numero = "PN") => ({
  field,
  value: {
    messaging_product: "whatsapp",
    metadata: { display_phone_number: "5511300000000", phone_number_id: numero },
    ...conteudo,
  },
});
const envelope = (...changes: unknown[]) =>
  JSON.stringify({ object: "whatsapp_business_account", entry: [{ id: "WABA", changes }] });
const mensagens = (...lista: unknown[]) => envelope(change("messages", { messages: lista }));

/** Entrega assinada, como a Meta manda. O mesmo `corpo` duas vezes é a reentrega. */
async function entregar(corpo: string, opcoes: { token?: string; segredo?: string } = {}) {
  const hmac = createHmac("sha256", opcoes.segredo ?? APP_SECRET).update(corpo, "utf8").digest("hex");
  const token = opcoes.token ?? TOKEN;
  const res = await POST(
    new Request(`http://x/api/v1/webhooks/meta/${token}`, {
      method: "POST",
      body: corpo,
      headers: { "x-hub-signature-256": `sha256=${hmac}` },
    }) as never,
    { params: Promise.resolve({ token }) },
  );
  const cru = await res.text();
  // Vale para TODA resposta deste arquivo: nada do banco nem do cliente sai pelo corpo.
  expect(cru).not.toContain("detalhe interno");
  expect(cru).not.toContain(CLIENTE);
  return { status: res.status, outcomes: (JSON.parse(cru) as { outcomes?: string[] }).outcomes };
}

const gravadas = () => banco.tabelas["messages"]!.map((m) => m["external_id"]);
const arquivadas = () => banco.tabelas["webhook_events_log"]!;
const vezes = (f: unknown) => vi.mocked(f as () => void).mock.calls.length;

beforeEach(() => {
  vi.clearAllMocks();
  limparCacheDoNumeroInterno();
  bancoSao();
  banco = novoBanco();
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});

describe("falha passageira: a Meta recebe 503 e manda de novo", () => {
  it.each([
    ["o INSERT da mensagem estoura o tempo", () => (recusaDaMensagem = { "wamid.A": "57014" })],
    ["a conexão cai ao gravar o contato", () => (recusaDaRpc = { fn_upsert_wa_contact: "08006" })],
    ["a gravação da conversa falha", () => (recusaDaRpc = { fn_upsert_wa_conversation: "53300" })],
    ["o contato volta sem id e sem erro", () => (recusaDaRpc = { fn_upsert_wa_contact: null })],
    ["a leitura do número falha", () => (recusaDaSessao = { coluna: "meta_phone_number_id", codigo: "57014" })],
    ["a leitura do token falha", () => (recusaDaSessao = { coluna: "webhook_path_token", codigo: "57014" })],
  ] as const)("%s", async (_nome, quebrar) => {
    const corpo = mensagens(texto("wamid.A"));
    quebrar();
    expect((await entregar(corpo)).status).toBe(503);
    expect(gravadas()).toEqual([]);

    bancoSao();
    expect(await entregar(corpo)).toEqual({ status: 200, outcomes: ["ingested"] });
    expect(gravadas()).toEqual(["wamid.A"]);
    expect(vezes(aplicarEfeitosPosEntrada)).toBe(1);
  });

  it("lote: a que falhou não segura as outras, e a reentrega não duplica mensagem nem efeito", async () => {
    const corpo = mensagens(texto("wamid.A"), texto("wamid.B"), texto("wamid.C"));
    recusaDaMensagem = { "wamid.B": "57014" };
    expect((await entregar(corpo)).status).toBe(503);
    expect(gravadas()).toEqual(["wamid.A", "wamid.C"]);

    bancoSao();
    expect(await entregar(corpo)).toEqual({ status: 200, outcomes: ["duplicate", "ingested", "duplicate"] });
    expect(gravadas()).toEqual(["wamid.A", "wamid.C", "wamid.B"]);
    // Três mensagens, três vezes cada efeito — e não cinco.
    expect(vezes(aplicarEfeitosPosEntrada)).toBe(3);
    expect(vezes(marcarConversaComMensagem)).toBe(3);
  });

  it("lote: uma mensagem que LANÇA não impede as seguintes de entrar", async () => {
    vi.mocked(aplicarEfeitosPosEntrada).mockRejectedValueOnce(new Error(DETALHE));
    expect((await entregar(mensagens(texto("wamid.A"), texto("wamid.B")))).status).toBe(503);
    expect(gravadas()).toEqual(["wamid.A", "wamid.B"]);
  });

  it("lote com status: a reentrega não repete o aviso de falha de entrega", async () => {
    banco.tabelas["messages"]!.push({
      id: "msg-saida", organization_id: ORG, external_id: "wamid.SAIDA", status: "sent",
    });
    const corpo = envelope(
      change("messages", { messages: [texto("wamid.A")] }),
      change("messages", { statuses: [{ id: "wamid.SAIDA", status: "failed", timestamp: "1700000000" }] }),
    );
    recusaDaMensagem = { "wamid.A": "57014" };
    expect((await entregar(corpo)).status).toBe(503);
    expect(vezes(emitirFalhaDeEntrega)).toBe(1);

    bancoSao();
    expect((await entregar(corpo)).status).toBe(200);
    expect(vezes(emitirFalhaDeEntrega)).toBe(1);
  });

  it("reação: passageira pede reentrega, e a reentrega grava uma vez", async () => {
    await entregar(mensagens(texto("wamid.A")));
    const corpo = mensagens({
      from: CLIENTE, id: "wamid.R", timestamp: "1700000000", type: "reaction",
      reaction: { message_id: "wamid.A", emoji: "👍" },
    });
    recusaDaMensagem = { "wamid.R": "57014" };
    expect((await entregar(corpo)).status).toBe(503);
    bancoSao();
    expect(await entregar(corpo)).toEqual({ status: 200, outcomes: ["reacao:ingested"] });
    expect(gravadas()).toEqual(["wamid.A", "wamid.R"]);
  });
});

describe("resposta da equipe a um caso (RESPONDER) com o banco falhando", () => {
  const comando = () =>
    mensagens({
      ...texto("wamid.CASO"),
      text: { body: "RESPONDER 0b1f7a2e-0000-4000-8000-000000000001 Pode dar 10%." },
    });

  beforeEach(() => {
    banco.tabelas["config_aviso_de_caso"] = [
      {
        organization_id: ORG,
        telefone_destino: `+${CLIENTE}`,
        destino_jid: null,
        resposta_whatsapp_habilitada: true,
        channel_session_id: SESSAO,
        destino_modo: "fixo",
        ligado: true,
      },
    ];
  });

  it("passageira: 503, e a reentrega registra a resposta", async () => {
    recusaDaRpc = { fn_responder_caso_por_whatsapp: "57014" };
    expect((await entregar(comando())).status).toBe(503);
    bancoSao();
    expect(await entregar(comando())).toEqual({ status: 200, outcomes: ["ignored"] });
    expect(gravadas()).toEqual([]);
  });

  it("definitiva: 200, sem a Meta repetir por dias, e o corpo fica guardado", async () => {
    recusaDaRpc = { fn_responder_caso_por_whatsapp: "22023" };
    expect(await entregar(comando())).toEqual({ status: 200, outcomes: ["failed"] });
    expect(arquivadas()).toEqual([expect.objectContaining({ status: "error" })]);
  });
});

describe("falha definitiva: 200, para a Meta não insistir, e o corpo fica guardado", () => {
  it("dado que o banco nunca vai aceitar: arquiva o corpo com o motivo, sem assinatura nem token", async () => {
    const corpo = mensagens(texto("wamid.A"));
    recusaDaMensagem = { "wamid.A": "P0001" };
    expect(await entregar(corpo)).toEqual({ status: 200, outcomes: ["failed"] });
    expect(arquivadas()).toEqual([
      expect.objectContaining({
        organization_id: ORG,
        channel_session_id: SESSAO,
        provider: CHANNEL_PROVIDER_META,
        status: "error",
        valid_signature: true,
        raw_body: corpo,
        error_message: expect.stringMatching(/^ingestao: mensagem: /),
      }),
    ]);
    const hmac = createHmac("sha256", APP_SECRET).update(corpo, "utf8").digest("hex");
    expect(JSON.stringify(arquivadas())).not.toContain(hmac);
    expect(JSON.stringify(arquivadas())).not.toContain(TOKEN);
  });

  it("lote com as duas falhas: a passageira manda (503), e a entrega fica guardada para o cron de retomada", async () => {
    recusaDaMensagem = { "wamid.A": "P0001", "wamid.B": "57014" };
    expect((await entregar(mensagens(texto("wamid.A"), texto("wamid.B")))).status).toBe(503);
    expect(arquivadas()).toEqual([
      expect.objectContaining({ status: "error", error_message: expect.stringMatching(/^transitoria: /) }),
    ]);
  });

  it.each([
    ["fora do contrato", '{"object":"whatsapp_business_account","entry":3}', "contrato_violado: entry"],
    ["que não é JSON", "{nao é json", "json_invalido"],
  ])("corpo assinado %s: 200, com o corpo guardado", async (_nome, corpo, motivo) => {
    expect(await entregar(corpo)).toEqual({ status: 200, outcomes: ["recusado:payload_invalido"] });
    expect(arquivadas()).toEqual([
      expect.objectContaining({ status: "error", raw_body: corpo, error_message: motivo }),
    ]);
  });

  it("conexão que não existe mais: 200 para a entrega assinada, sem gravar nada", async () => {
    const r = await entregar(mensagens(texto("wamid.A")), { token: "token-de-conexao-apagada" });
    expect(r).toEqual({ status: 200, outcomes: ["no_session"] });
    expect(gravadas()).toEqual([]);
    expect(arquivadas()).toEqual([]);
  });

  it("número que a conexão não administra: 200, sem arquivo, como antes", async () => {
    const r = await entregar(envelope(change("messages", { messages: [texto("wamid.A")] }, "999")));
    expect(r).toEqual({ status: 200, outcomes: ["no_session"] });
    expect(arquivadas()).toEqual([]);
  });
});

describe("a assinatura continua vindo antes de tudo", () => {
  it("assinatura errada: 401 com conexão, 404 sem — e nada é gravado nem arquivado", async () => {
    const corpo = mensagens(texto("wamid.A"));
    expect((await entregar(corpo, { segredo: "outro" })).status).toBe(401);
    expect((await entregar("{nao é json", { segredo: "outro" })).status).toBe(401);
    expect((await entregar(corpo, { segredo: "outro", token: "token-de-conexao-apagada" })).status).toBe(404);
    expect(gravadas()).toEqual([]);
    expect(arquivadas()).toEqual([]);
  });
});

/** Uma resposta dada pelo app do celular e um contato editado no endereço dele. */
const doCelular = () =>
  envelope(
    change("smb_message_echoes", {
      message_echoes: [{ from: "5511300000000", to: CLIENTE, id: "wamid.E", timestamp: "1700000000", type: "text", text: { body: "oi" } }],
    }),
    change("smb_app_state_sync", {
      state_sync: [{ type: "contact", contact: { full_name: "Cliente", phone_number: CLIENTE }, action: "add" }],
    }),
  );
const ecoSo = () =>
  envelope(
    change("smb_message_echoes", {
      message_echoes: [{ from: "5511300000000", to: CLIENTE, id: "wamid.E", timestamp: "1700000000", type: "text", text: { body: "oi" } }],
    }),
  );
const contatoSo = () =>
  envelope(
    change("smb_app_state_sync", {
      state_sync: [{ type: "contact", contact: { full_name: "Cliente", phone_number: CLIENTE }, action: "add" }],
    }),
  );

describe("eco e contato do app seguem a régua da mensagem; o histórico, a de antes", () => {
  it.each([
    ["eco", ecoSo],
    ["contato", contatoSo],
  ] as const)("%s: passageira 503, definitiva 200", async (tipo, corpo) => {
    recusaDaRpc = { fn_upsert_wa_contact: "57014" };
    expect((await entregar(corpo())).status).toBe(503);
    recusaDaRpc = { fn_upsert_wa_contact: "P0001" };
    expect(await entregar(corpo())).toEqual({ status: 200, outcomes: [`${tipo}:failed`] });
    expect(arquivadas()).toEqual([
      expect.objectContaining({ status: "error", error_message: expect.stringMatching(/^transitoria: /) }),
      expect.objectContaining({ status: "error", error_message: expect.stringMatching(new RegExp(`^ingestao: ${tipo}: `)) }),
    ]);
  });

  it("a reentrega grava o eco e pausa a IA uma vez só", async () => {
    recusaDaMensagem = { "wamid.E": "57014" };
    expect((await entregar(doCelular())).status).toBe(503);
    expect(vezes(pausarIaPorAtendimentoManual)).toBe(0);
    bancoSao();
    expect((await entregar(doCelular())).status).toBe(200);
    expect((await entregar(doCelular())).status).toBe(200);
    expect(gravadas()).toEqual(["wamid.E"]);
    expect(vezes(pausarIaPorAtendimentoManual)).toBe(1);
  });

  it("lote do histórico: 200 e capturado", async () => {
    const r = await entregar(envelope(change("history", { history: [{ metadata: { phase: 0 }, threads: [] }] })));
    expect(r).toEqual({ status: 200, outcomes: ["historico:capturado"] });
    expect(banco.tabelas["meta_historico_lotes"]).toHaveLength(1);
  });
});

describe("canal parceiro (mesma ingestão, pela entrada genérica)", () => {
  const SEGREDO = "whsec_segredo_do_painel_123";

  async function entregarParceiro(corpo: string) {
    const ts = String(Math.floor(Date.now() / 1000));
    const sig = createHmac("sha256", SEGREDO).update(`${ts}.${corpo}`, "utf8").digest("hex");
    const res = await processarEntradaDoCanal(banco as never, {
      sessao: { id: SESSAO, organization_id: ORG, provider: CHANNEL_PROVIDER_DATAFY },
      rawBody: corpo,
      headers: new Headers({ "x-datafy-signature-256": `sha256=${sig}`, "x-datafy-timestamp": ts }),
      secret: SEGREDO,
      requestId: "req-1",
    });
    const cru = await res.text();
    expect(cru).not.toContain("detalhe interno");
    return { status: res.status, corpo: cru };
  }

  beforeEach(() => vi.stubEnv("DATAFY_ENABLED", "true"));

  it("passageira: 503, e a reentrega completa o lote sem repetir efeito", async () => {
    const corpo = mensagens(texto("wamid.A"), texto("wamid.B"));
    recusaDaMensagem = { "wamid.A": "57014" };
    expect((await entregarParceiro(corpo)).status).toBe(503);
    expect(gravadas()).toEqual(["wamid.B"]);
    expect(arquivadas()[0]).toMatchObject({ status: "error" });

    bancoSao();
    expect((await entregarParceiro(corpo)).status).toBe(200);
    expect(gravadas()).toEqual(["wamid.B", "wamid.A"]);
    expect(vezes(aplicarEfeitosPosEntrada)).toBe(2);
  });

  it.each([
    ["eco", ecoSo],
    ["contato", contatoSo],
  ] as const)("%s do app: passageira 503, definitiva 200 com o motivo no arquivo", async (_tipo, corpo) => {
    recusaDaRpc = { fn_upsert_wa_contact: "57014" };
    expect((await entregarParceiro(corpo())).status).toBe(503);
    recusaDaRpc = { fn_upsert_wa_contact: "P0001" };
    expect((await entregarParceiro(corpo())).status).toBe(200);
    expect(arquivadas().at(-1)).toMatchObject({ error_message: "mensagem_nao_gravada" });
  });

  it("lote do histórico que não gravou: 503 sem o motivo do banco no corpo", async () => {
    banco.from = ((from) => (tabela: string) => {
      const q = from(tabela);
      if (tabela === "meta_historico_lotes") {
        const falha = Promise.resolve({ data: null, error: { message: DETALHE } });
        q.then = falha.then.bind(falha) as typeof q.then;
      }
      return q;
    })(banco.from.bind(banco)) as BancoEmMemoria["from"];
    const corpo = envelope(change("history", { history: [{ metadata: { phase: 0 }, threads: [] }] }));
    expect((await entregarParceiro(corpo)).status).toBe(503);
  });

  it("definitiva: 200, com o motivo no arquivo", async () => {
    recusaDaMensagem = { "wamid.A": "P0001" };
    expect((await entregarParceiro(mensagens(texto("wamid.A")))).status).toBe(200);
    expect(arquivadas()[0]).toMatchObject({ error_message: "mensagem_nao_gravada" });
  });
});

describe("tamanho do corpo", () => {
  it("lote de 9 MB assinado entra (a assinatura confere sobre o corpo cru); acima de 10 MB é 413", async () => {
    const com = (id: string, mb: number) =>
      JSON.stringify({ ...JSON.parse(mensagens(texto(id))), folga: "x".repeat(mb * 1024 * 1024) });
    expect((await entregar(com("wamid.G", 9))).status).toBe(200);
    expect((await entregar(com("wamid.H", 10))).status).toBe(413);
    expect(gravadas()).toEqual(["wamid.G"]);
  });
});
