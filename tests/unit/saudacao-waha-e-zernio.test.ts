import type { SupabaseClient } from "@supabase/supabase-js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * D-262 — WAHA e Zernio passam a reconhecer a saudação automática do app
 * WhatsApp Business, como já faziam o canal oficial e o QR (2.28.1): a saída que
 * sai até 5 s depois de o cliente começar a falar é gravada com a marca e NÃO
 * pausa a IA. A resposta de uma pessoa (20 s depois) continua pausando.
 *
 * A ingestão, a regra do tempo e a pausa são as REAIS; só o banco é de memória,
 * e ele aplica os filtros das consultas.
 */

const envMock: Record<string, string> = { ANTHROPIC_API_KEY: "sk-ant-teste" };
vi.mock("@/lib/env", () => ({
  get env() {
    return envMock;
  },
}));
vi.mock("@/lib/audit", () => ({ audit: vi.fn(async () => {}), isServiceRoleConfigured: () => false }));
vi.mock("@/lib/logger", () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } }));
vi.mock("@/lib/channels/health", () => ({ sincronizarSaudeDaConexao: vi.fn(async () => {}) }));
vi.mock("@/lib/channels/contato-por-telefone", () => ({ encontrarContatoPorTelefone: async () => null }));
vi.mock("@/lib/escalacao/numero-interno-de-aviso", () => ({
  ehNumeroInternoDeAviso: async () => false,
  registrarMensagemIgnorada: async () => undefined,
}));
// O nascimento do negócio pela conversa do celular não é o que se mede aqui.
vi.mock("@/lib/leads/nascimento-do-lead", async (orig) => ({
  ...(await orig<typeof import("@/lib/leads/nascimento-do-lead")>()),
  garantirLeadDaConversa: vi.fn(async () => ({ status: "ignorado" })),
}));
vi.mock("@/lib/channels/zernio/credentials", async (orig) => ({
  ...(await orig<typeof import("@/lib/channels/zernio/credentials")>()),
  resolveZernioCreds: vi.fn(),
}));

import { ingestZernioInbound } from "@/lib/channels/zernio/ingest";
import { dispatchWahaEvent } from "@/lib/waha/ingest";

const ORG = "org-1";
const CONV = "conv-1";
const T0 = new Date("2026-12-20T14:10:10.000Z");
const em = (ms: number) => new Date(T0.getTime() + ms);

type Linha = Record<string, unknown>;

function valor(linha: Linha, coluna: string): unknown {
  const [base, chave] = coluna.split("->>");
  const v = linha[base!];
  if (chave === undefined) return v;
  if (v === null || typeof v !== "object") return null;
  const dentro = (v as Linha)[chave];
  return dentro === undefined || dentro === null ? null : String(dentro);
}

/** O instante como número: `sent_at` aparece em ISO e o filtro chega em ISO. */
const ms = (v: unknown) => Date.parse(String(v));
const comparar = (a: unknown, b: unknown) => {
  const x = ms(a);
  const y = ms(b);
  return Number.isFinite(x) && Number.isFinite(y) ? x - y : String(a).localeCompare(String(b));
};

function banco() {
  const conversa: Linha = {
    id: CONV,
    organization_id: ORG,
    contact_id: "contact-1",
    status: "open",
    assignee_kind: null,
    bot_silenced_until: null,
    metadata: {},
    last_inbound_at: T0.toISOString(),
    last_outbound_at: null,
  };
  const tabelas: Record<string, Linha[]> = {
    conversations: [conversa],
    organizations: [{ id: ORG, settings: {} }],
    messages: [
      {
        id: "entrada-1",
        organization_id: ORG,
        conversation_id: CONV,
        direction: "inbound",
        type: "text",
        body: "quero saber o preço",
        sent_via: null,
        external_id: "wamid.ENTRADA",
        sent_at: T0.toISOString(),
        metadata: {},
      },
    ],
  };
  const marcas: Linha[] = [];

  const from = (tabela: string) => {
    const linhas = (tabelas[tabela] ??= []);
    let r = [...linhas];
    let op: "select" | "update" | "delete" | "insert" = "select";
    let patch: Linha | null = null;
    let erro: { code: string; message: string } | null = null;
    const fechar = () => {
      if (op === "update" && patch) for (const l of r) Object.assign(l, patch);
      if (op === "delete") for (const l of r) linhas.splice(linhas.indexOf(l), 1);
      return r;
    };
    const filtro = (f: (l: Linha) => boolean) => ((r = r.filter(f)), q);
    const q: Record<string, unknown> = {
      select: () => q,
      eq: (c: string, v: unknown) => filtro((l) => valor(l, c) === v),
      neq: (c: string, v: unknown) => filtro((l) => valor(l, c) !== null && valor(l, c) !== v),
      is: (c: string, v: unknown) => filtro((l) => (valor(l, c) ?? null) === v),
      in: (c: string, v: unknown[]) => filtro((l) => v.includes(valor(l, c))),
      gte: (c: string, v: string) => filtro((l) => valor(l, c) != null && comparar(valor(l, c), v) >= 0),
      gt: (c: string, v: string) => filtro((l) => valor(l, c) != null && comparar(valor(l, c), v) > 0),
      lte: (c: string, v: string) => filtro((l) => valor(l, c) != null && comparar(valor(l, c), v) <= 0),
      lt: (c: string, v: string) => filtro((l) => valor(l, c) != null && comparar(valor(l, c), v) < 0),
      // A pausa manual só grava se o silêncio não aumentou desde a leitura.
      or: (expressao: string) => {
        const limite = /^bot_silenced_until\.is\.null,bot_silenced_until\.lt\."([^"]+)"$/.exec(expressao)?.[1];
        if (!limite) throw new Error(`filtro não modelado: ${expressao}`);
        return filtro((l) => {
          const atual = l.bot_silenced_until as string | null;
          return atual === null || (atual !== "infinity" && ms(atual) < ms(limite));
        });
      },
      order: (c: string, o?: { ascending?: boolean }) => {
        r.sort((a, b) => comparar(valor(a, c), valor(b, c)) * (o?.ascending === false ? -1 : 1));
        return q;
      },
      limit: (n: number) => ((r = r.slice(0, n)), q),
      range: (de: number, ate: number) => ((r = r.slice(de, ate + 1)), q),
      insert: (l: Linha) => {
        op = "insert";
        if (l.external_id && linhas.some((x) => x.external_id === l.external_id)) {
          erro = { code: "23505", message: "duplicate key" };
          r = [];
          return q;
        }
        const nova = { id: `${tabela}-${linhas.length + 1}`, ...l };
        linhas.push(nova);
        r = [nova];
        return q;
      },
      update: (p: Linha) => ((op = "update"), (patch = p), q),
      delete: () => ((op = "delete"), q),
      maybeSingle: async () => ({ data: erro ? null : (fechar()[0] ?? null), error: erro }),
      single: async () => ({ data: erro ? null : (fechar()[0] ?? null), error: erro }),
      then: (ok: (v: unknown) => unknown) =>
        Promise.resolve({ data: erro ? null : fechar(), error: erro }).then(ok),
    };
    // Filtro que este banco não aplica (`not`, `filter`…) passa adiante:
    // nenhum deles decide o que estes casos medem.
    return new Proxy(q, { get: (alvo, prop) => (prop in alvo ? alvo[prop as string] : () => q) });
  };
  const rpc = async (nome: string, args: Linha) => {
    if (nome === "fn_upsert_wa_contact") return { data: "contact-1", error: null };
    if (nome === "fn_upsert_wa_conversation") return { data: CONV, error: null };
    if (nome === "fn_mark_conversation_message") {
      marcas.push(args);
      conversa[args.p_direction === "inbound" ? "last_inbound_at" : "last_outbound_at"] = args.p_at;
    }
    return { data: null, error: null };
  };
  return {
    admin: { from, rpc } as unknown as SupabaseClient,
    conversa,
    marcas,
    saida: () => tabelas.messages!.find((m) => m.direction === "outbound"),
  };
}

beforeEach(() => {
  vi.useFakeTimers({ now: em(3_000), toFake: ["Date"] });
});
afterEach(() => {
  vi.useRealTimers();
});

describe("WAHA: mensagem fromMe", () => {
  const SESSAO = { id: "sess-1", organization_id: ORG, is_warmup_complete: true, warmup_started_at: null };
  const envelope = (enviadaEm: Date, id = "ABCD") => ({
    event: "message.any",
    payload: {
      id: `true_5519999999999@c.us_${id}`,
      fromMe: true,
      to: "5519999999999@c.us",
      body: "Olá! Já vamos te atender.",
      type: "chat",
      timestamp: Math.floor(enviadaEm.getTime() / 1000),
    },
  });

  it("saudação 1 s depois da entrada: gravada com a marca, a IA segue liberada e o carimbo usa o sent_at da linha", async () => {
    const b = banco();
    await dispatchWahaEvent(b.admin as never, SESSAO, envelope(em(1_000)), "req-1");

    expect(b.saida()?.metadata).toMatchObject({ resposta_automatica_do_app: true });
    expect(b.conversa.bot_silenced_until).toBeNull();
    // `fn_mark_conversation_message` reconhece a saudação pela linha com este instante.
    const carimbo = b.marcas.find((m) => m.p_direction === "outbound");
    expect(carimbo && ms(carimbo.p_at)).toBe(ms(b.saida()?.sent_at));
  });

  it("controle: pessoa no celular 20 s depois — sem marca, e a IA pausa", async () => {
    const b = banco();
    await dispatchWahaEvent(b.admin as never, SESSAO, envelope(em(20_000)), "req-1");

    expect(b.saida()?.metadata).not.toHaveProperty("resposta_automatica_do_app");
    expect(b.conversa.bot_silenced_until).not.toBeNull();
  });
});

describe("Zernio: saída feita fora do CRM", () => {
  const evento = (enviadaEm: Date) => ({
    id: "evt_1",
    event: "message.sent",
    account: { id: "acc_1" },
    conversation: { participantId: "5519999999999", participantName: "Cliente" },
    message: {
      id: "m_1",
      conversationId: "thread-1",
      platform: "whatsapp",
      platformMessageId: "wamid.SAIDA",
      direction: "outgoing",
      text: "Olá! Já vamos te atender.",
      attachments: [],
      sender: { phoneNumber: "+5519999999999", name: "Cliente" },
      sentAt: enviadaEm.toISOString(),
    },
  });
  const ENTRADA = { organizationId: ORG, channelSessionId: "sess-1" };

  it("saudação 1 s depois da entrada: gravada com a marca, e a IA segue liberada", async () => {
    const b = banco();
    const r = await ingestZernioInbound(b.admin, { ...ENTRADA, payload: evento(em(1_000)) });

    expect(r.status).toBe("ingested");
    expect(b.saida()?.metadata).toMatchObject({ resposta_automatica_do_app: true });
    expect(b.conversa.bot_silenced_until).toBeNull();
  });

  it("controle: pessoa 20 s depois — sem marca, e a IA pausa", async () => {
    const b = banco();
    await ingestZernioInbound(b.admin, { ...ENTRADA, payload: evento(em(20_000)) });

    expect(b.saida()?.metadata).not.toHaveProperty("resposta_automatica_do_app");
    expect(b.conversa.bot_silenced_until).not.toBeNull();
  });
});
