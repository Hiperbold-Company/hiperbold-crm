/**
 * D-261 pelo caminho REAL da ingestão: o aviso da automação ao atendente não
 * cria contato, conversa nem linha em `messages`, nas duas pontas, no canal por
 * QR (UAZAPI e WAHA) e no oficial (Meta e Zernio); a mensagem comum do mesmo
 * número entra.
 *
 * O registro do envio é feito pelas funções de verdade
 * (`registrarIdDoAviso`/`registrarConteudoDoAviso`) num falso em memória; o que
 * se mede é se a ingestão chega ou não a `fn_upsert_wa_contact`.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const envMock: Record<string, string> = {
  ANTHROPIC_API_KEY: "sk-ant-teste",
  AI_GATEWAY_API_KEY: "",
  AI_GATEWAY_BASE_URL: "",
  OPENROUTER_API_KEY: "",
  OPENROUTER_BASE_URL: "",
  OPENAI_API_KEY: "",
};
vi.mock("@/lib/env", () => ({
  get env() {
    return envMock;
  },
}));
vi.mock("@/lib/audit", () => ({ audit: vi.fn(async () => {}), isServiceRoleConfigured: () => false }));
vi.mock("@/lib/logger", () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } }));
vi.mock("@/lib/channels/health", () => ({ sincronizarSaudeDaConexao: vi.fn(async () => {}) }));
vi.mock("@/lib/channels/pos-entrada", () => ({ aplicarEfeitosPosEntrada: vi.fn(async () => {}) }));
vi.mock("@/lib/channels/marcar-conversa", () => ({ marcarConversaComMensagem: vi.fn(async () => {}) }));
vi.mock("@/lib/escalacao/atendimento-manual", async (original) => ({
  ...(await original<typeof import("@/lib/escalacao/atendimento-manual")>()),
  pausarIaPorAtendimentoManual: vi.fn(async () => {}),
  PRAZO_DO_SILENCIO_MS: 3 * 60 * 60 * 1000,
}));

import { TABELA_DOS_AVISOS, registrarConteudoDoAviso, registrarIdDoAviso } from "@/lib/automacoes/aviso-na-ingestao";
import { ingestMetaInbound } from "@/lib/channels/meta/ingest";
import { ingestUazapiMensagem } from "@/lib/channels/uazapi/ingest";
import type { UazapiMensagemLida } from "@/lib/channels/uazapi/webhook";
import { dispatchWahaEvent } from "@/lib/waha/ingest";
import { ingestZernioInbound } from "@/lib/channels/zernio/ingest";

const ORG = "00000000-0000-4000-8000-000000000001";
const DA_EMPRESA = "sess-empresa";
const DA_ATENDENTE = "sess-atendente";
const FONE_DA_EMPRESA = "+5535991110000";
const FONE_DA_ATENDENTE = "+5535992220000";
const TEXTO_DO_AVISO = "Novo lead: Maria Souza, +5535993334444";
const ID = "3EB0C767D26A3A1E7E2E";

type Linha = Record<string, unknown>;
let avisos: Linha[];
let rpcs: string[];
let mensagensInseridas: number;

/** Falso permissivo: só a tabela dos avisos e `channel_sessions` respondem de verdade. */
function admin(): never {
  const tabela = (nome: string) => {
    const filtros: Array<(l: Linha) => boolean> = [];
    let modo = "select";
    const linhas = (): Linha[] => {
      if (nome === TABELA_DOS_AVISOS) return avisos.filter((l) => filtros.every((f) => f(l)));
      if (nome === "channel_sessions") {
        return [{ id: DA_ATENDENTE, organization_id: ORG, phone_number: FONE_DA_ATENDENTE }].filter((l) =>
          filtros.every((f) => f(l)),
        );
      }
      return [];
    };
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const chain: any = new Proxy(
      {},
      {
        get(_t, prop: string) {
          if (prop === "eq") return (c: string, v: unknown) => (filtros.push((l) => l[c] === undefined || l[c] === v), chain);
          if (prop === "in") return (c: string, v: unknown[]) => (filtros.push((l) => l[c] === undefined || v.includes(l[c])), chain);
          if (prop === "gte") return (c: string, v: string) => (filtros.push((l) => l[c] === undefined || String(l[c]) >= v), chain);
          if (prop === "lt") return (c: string, v: string) => (filtros.push((l) => l[c] === undefined || String(l[c]) < v), chain);
          if (prop === "insert") {
            return () => {
              modo = "insert";
              if (nome === "messages") mensagensInseridas++;
              return chain;
            };
          }
          if (prop === "upsert") {
            return async (novas: Linha[]) => {
              for (const n of novas) {
                const i = avisos.findIndex((l) => l.organization_id === n.organization_id && l.impressao === n.impressao);
                if (i >= 0) avisos[i] = n;
                else avisos.push(n);
              }
              return { error: null };
            };
          }
          if (prop === "maybeSingle" || prop === "single") {
            return async () => {
              if (nome === "messages" && modo === "insert") return { data: { id: "msg-1" }, error: null };
              return { data: linhas()[0] ?? null, error: null };
            };
          }
          if (prop === "then") return (r: (v: unknown) => unknown) => r({ data: linhas(), error: null });
          return () => chain;
        },
      },
    );
    return chain;
  };
  return {
    from: (n: string) => tabela(n),
    rpc: async (fn: string) => {
      rpcs.push(fn);
      if (fn === "fn_upsert_wa_contact") return { data: "contact-1", error: null };
      if (fn === "fn_upsert_wa_conversation") return { data: "conv-1", error: null };
      return { data: null, error: null };
    },
  } as never;
}

/** O que a ação grava ao avisar a atendente pelo canal por QR: conteúdo antes, id depois. */
async function avisoEnviado(externalId: string | null = ID) {
  const a = admin();
  await registrarConteudoDoAviso(a, {
    organizationId: ORG,
    channelSessionId: DA_EMPRESA,
    telefone: FONE_DA_ATENDENTE,
    texto: TEXTO_DO_AVISO,
  });
  if (externalId) await registrarIdDoAviso(a, { organizationId: ORG, channelSessionId: DA_EMPRESA, externalId });
}

const criouContato = () => rpcs.includes("fn_upsert_wa_contact");

beforeEach(() => {
  avisos = [];
  rpcs = [];
  mensagensInseridas = 0;
});

const uazapi = (over: Partial<UazapiMensagemLida>): UazapiMensagemLida => ({
  direction: "inbound",
  viaApi: false,
  externalId: ID,
  chatId: "553591110000@s.whatsapp.net",
  phone: FONE_DA_EMPRESA,
  lid: null,
  displayName: "Empresa",
  text: TEXTO_DO_AVISO,
  tipo: "text",
  mime: null,
  sentAt: new Date().toISOString(),
  quotedExternalId: null,
  anuncio: null,
  ...over,
});

describe("UAZAPI", () => {
  it("(a) eco do aviso na conexão da empresa: ignorado, sem contato nem mensagem", async () => {
    await avisoEnviado();
    const r = await ingestUazapiMensagem(admin(), {
      organizationId: ORG,
      channelSessionId: DA_EMPRESA,
      msg: uazapi({ direction: "outbound", viaApi: true, chatId: "553592220000@s.whatsapp.net", phone: FONE_DA_ATENDENTE }),
    });
    expect(r).toEqual({ status: "ignored", reason: "aviso_ao_atendente" });
    expect(criouContato()).toBe(false);
    expect(mensagensInseridas).toBe(0);
  });

  it("(a) entrada do aviso na conexão da atendente: ignorada", async () => {
    await avisoEnviado();
    const r = await ingestUazapiMensagem(admin(), { organizationId: ORG, channelSessionId: DA_ATENDENTE, msg: uazapi({}) });
    expect(r.status).toBe("ignored");
    expect(criouContato()).toBe(false);
  });

  it("(c) remetente só com @lid, sem telefone: ignorada pelo id", async () => {
    await avisoEnviado();
    const r = await ingestUazapiMensagem(admin(), {
      organizationId: ORG,
      channelSessionId: DA_ATENDENTE,
      msg: uazapi({ chatId: "123456789012345@lid", phone: null, lid: "123456789012345" }),
    });
    expect(r).toEqual({ status: "ignored", reason: "aviso_ao_atendente" });
    expect(criouContato()).toBe(false);
  });

  it("(b) outra mensagem do mesmo número da empresa entra normalmente", async () => {
    await avisoEnviado();
    const r = await ingestUazapiMensagem(admin(), {
      organizationId: ORG,
      channelSessionId: DA_ATENDENTE,
      msg: uazapi({ externalId: "3EB0AAAA22223333", text: "Bom dia, chegou o lead da Maria?" }),
    });
    expect(r.status).toBe("ingested");
    expect(criouContato()).toBe(true);
    expect(mensagensInseridas).toBe(1);
  });
});

describe("WAHA", () => {
  const SESSION = { id: DA_ATENDENTE, organization_id: ORG, is_warmup_complete: true, warmup_started_at: null };

  it("(c) entrada com remetente @lid e id composto: ignorada, sem contato", async () => {
    await avisoEnviado();
    await dispatchWahaEvent(
      admin(),
      SESSION as never,
      {
        event: "message",
        payload: {
          id: `false_123456789012345@lid_${ID}`,
          from: "123456789012345@lid",
          fromMe: false,
          body: TEXTO_DO_AVISO,
          type: "chat",
          timestamp: Math.floor(Date.now() / 1000),
        },
      } as never,
      "req-1",
    );
    expect(criouContato()).toBe(false);
    expect(mensagensInseridas).toBe(0);
  });

  it("(a) eco fromMe do aviso na conexão da empresa, antes de o id voltar: ignorado pelo conteúdo", async () => {
    await avisoEnviado(null);
    await dispatchWahaEvent(
      admin(),
      { ...SESSION, id: DA_EMPRESA } as never,
      {
        event: "message.any",
        payload: {
          id: `true_553592220000@c.us_${ID}`,
          fromMe: true,
          to: "553592220000@c.us",
          body: TEXTO_DO_AVISO,
          type: "chat",
          timestamp: Math.floor(Date.now() / 1000),
        },
      } as never,
      "req-2",
    );
    expect(criouContato()).toBe(false);
    expect(mensagensInseridas).toBe(0);
  });

  it("(b) mensagem comum do número da empresa entra", async () => {
    await avisoEnviado();
    await dispatchWahaEvent(
      admin(),
      SESSION as never,
      {
        event: "message",
        payload: {
          id: "false_553591110000@c.us_3EB0AAAA22223333",
          from: "553591110000@c.us",
          fromMe: false,
          body: "Bom dia, chegou o lead da Maria?",
          type: "chat",
          timestamp: Math.floor(Date.now() / 1000),
        },
      } as never,
      "req-3",
    );
    expect(criouContato()).toBe(true);
  });
});

/** Mesma estrutura de um wamid real recebido: telefone de quem enviou e o id. */
function wamid(telefone: string, id: string): string {
  const fone = Buffer.from(telefone.replace(/\D/g, ""), "latin1");
  const idB = Buffer.from(id, "latin1");
  const bytes = Buffer.concat([
    Buffer.from([0x1c, 0x18, fone.length]),
    fone,
    Buffer.from([0x15, 0x02, 0x00, 0x12, 0x18, idB.length]),
    idB,
    Buffer.from([0x00]),
  ]);
  return `wamid.${bytes.toString("base64")}`;
}

describe("Meta (canal oficial)", () => {
  const evento = (over: Record<string, unknown>) =>
    ({
      phoneNumberId: "pn-1",
      from: "553591110000",
      profileName: "Empresa",
      externalId: wamid(FONE_DA_EMPRESA, ID),
      type: "text",
      text: TEXTO_DO_AVISO,
      sentAt: new Date(),
      ...over,
    }) as never;

  it("(a) entrada do aviso na conexão oficial da atendente: ignorada", async () => {
    await avisoEnviado();
    const r = await ingestMetaInbound(admin(), evento({}), {
      organizationId: ORG,
      channelSessionId: DA_ATENDENTE,
    } as never);
    expect(r).toEqual({ status: "ignored", reason: "aviso_ao_atendente" });
    expect(criouContato()).toBe(false);
  });

  it("(b) mensagem comum do mesmo número entra", async () => {
    await avisoEnviado();
    const r = await ingestMetaInbound(
      admin(),
      evento({ externalId: wamid(FONE_DA_EMPRESA, "3EB0AAAA22223333"), text: "Bom dia" }),
      { organizationId: ORG, channelSessionId: DA_ATENDENTE } as never,
    );
    expect(r.status).not.toBe("ignored");
    expect(criouContato()).toBe(true);
  });
});

describe("Zernio (canal oficial por provedor)", () => {
  const evento = (direcao: "incoming" | "outgoing", over: Record<string, unknown> = {}) => ({
    id: "evt_1",
    event: direcao === "incoming" ? "message.received" : "message.sent",
    account: { id: "acc_1" },
    conversation: { participantId: FONE_DA_ATENDENTE.replace(/\D/g, ""), participantName: "Tati" },
    message: {
      id: "m_1",
      conversationId: "conv-zernio-1",
      platform: "whatsapp",
      platformMessageId: wamid(FONE_DA_EMPRESA, ID),
      direction: direcao,
      text: TEXTO_DO_AVISO,
      attachments: [],
      sender: { phoneNumber: FONE_DA_EMPRESA, name: "Empresa" },
      sentAt: "2026-12-21T12:00:00.000Z",
      ...over,
    },
  });

  it("(a) entrada do aviso na conexão da atendente: ignorada pelo id, sem contato", async () => {
    await avisoEnviado();
    const r = await ingestZernioInbound(admin(), {
      organizationId: ORG,
      channelSessionId: DA_ATENDENTE,
      payload: evento("incoming"),
    });
    expect(r).toEqual({ status: "ignored", reason: "aviso_ao_atendente" });
    expect(criouContato()).toBe(false);
    expect(mensagensInseridas).toBe(0);
  });

  it("(a) eco do aviso na conexão que enviou, antes de o id voltar: ignorado pelo conteúdo", async () => {
    await avisoEnviado(null);
    const r = await ingestZernioInbound(admin(), {
      organizationId: ORG,
      channelSessionId: DA_EMPRESA,
      payload: evento("outgoing", { platformMessageId: wamid(FONE_DA_ATENDENTE, "3EB0FFFF00001111") }),
    });
    expect(r).toEqual({ status: "ignored", reason: "aviso_ao_atendente" });
    expect(criouContato()).toBe(false);
  });

  it("(b) mensagem comum do mesmo número entra", async () => {
    await avisoEnviado();
    const r = await ingestZernioInbound(admin(), {
      organizationId: ORG,
      channelSessionId: DA_ATENDENTE,
      payload: evento("incoming", { platformMessageId: wamid(FONE_DA_EMPRESA, "3EB0AAAA22223333"), text: "Bom dia" }),
    });
    expect(r.reason).not.toBe("aviso_ao_atendente");
    expect(criouContato()).toBe(true);
  });
});
