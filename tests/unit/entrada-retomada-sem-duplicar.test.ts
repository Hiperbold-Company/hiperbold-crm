import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * A mensagem do cliente que o banco recusou por um instante, ou cujos efeitos falharam, volta a
 * ser tentada em TODOS os canais, sem repetir nada (oficial #6301, ampliado).
 *
 * Medido pelo estado de um banco de memória, com o unique de `messages` e a chave de
 * `efeitos_da_entrada` valendo: quantas mensagens, quantos pedidos de resposta, quantos avisos.
 */
vi.mock("@/lib/audit", () => ({ audit: async () => undefined }));
vi.mock("@/lib/dev/kick-local-pipeline", async (original) => ({
  ...(await original<Record<string, unknown>>()),
  acelerarFollowupDoInbound: async () => undefined,
  drenarEventosDoInbound: async () => undefined,
}));

import { aplicarEfeitosPosEntrada } from "@/lib/channels/pos-entrada";
import { refazerEfeitosPendentes } from "@/lib/channels/refazer-efeitos";
import { reprocessarArquivoDosCanais } from "@/lib/channels/reprocessar-canais";
import { logger } from "@/lib/logger";

type Linha = Record<string, unknown>;
const ORG = "org-1";
const AGORA = new Date("2026-12-22T15:00:00.000Z");
const minAtras = (n: number) => new Date(AGORA.getTime() - n * 60_000).toISOString();

let banco: Record<string, Linha[]>;
/** Chave `tabela:operação` ou `rpc:<evento>` → quantas vezes ainda falha. */
let falhas: Record<string, number>;
let seq = 0;

const tabela = (t: string) => (banco[t] ??= []);
function falhar(chave: string) {
  if (!falhas[chave]) return null;
  falhas[chave] -= 1;
  return { code: "57014", message: "statement timeout" };
}
const UNICOS: Record<string, (a: Linha, b: Linha) => boolean> = {
  messages: (a, b) => !!a.external_id && a.organization_id === b.organization_id && a.external_id === b.external_id,
  efeitos_da_entrada: (a, b) => a.message_id === b.message_id,
  agent_inbox_items: (a, b) => a.kind === b.kind && a.ref_id === b.ref_id && b.status === "open",
};

function consulta(t: string, op: "select" | "insert" | "update", valores?: Linha) {
  const filtros: Array<(l: Linha) => boolean> = [];
  let limite = Infinity;
  const rodar = () => {
    const error = falhar(`${t}:${op}`);
    if (error) return { data: null, error };
    if (op === "insert") {
      const nova: Linha = { id: `${t}-${++seq}`, created_at: new Date().toISOString(), ...valores };
      if (t === "efeitos_da_entrada") Object.assign(nova, { tentativas: 0, concluido_em: null, iniciado_em: new Date().toISOString() }, valores);
      if (tabela(t).some((l) => UNICOS[t]?.(nova, l))) return { data: null, error: { code: "23505", message: "dup" } };
      tabela(t).push(nova);
      return { data: [nova], error: null };
    }
    const achadas = tabela(t).filter((l) => filtros.every((f) => f(l))).slice(0, limite);
    if (op === "update") achadas.forEach((l) => Object.assign(l, valores));
    return { data: achadas.map((l) => ({ ...l })), error: null };
  };
  const q: Record<string, unknown> = {};
  const f = (nome: string, teste: (l: unknown, v: never) => boolean) => {
    q[nome] = (col: string, v: never) => {
      filtros.push((l) => teste(l[col] ?? null, v));
      return q;
    };
  };
  f("eq", (a, v) => a === v);
  f("neq", (a, v) => a !== v);
  f("is", (a, v) => a === v);
  f("in", (a, v) => (v as unknown[]).includes(a));
  f("lt", (a, v) => (a as string) < (v as string));
  f("lte", (a, v) => (a as string) <= (v as string));
  f("gt", (a, v) => (a as string) > (v as string));
  f("gte", (a, v) => (a as string) >= (v as string));
  f("like", (a, v) => typeof a === "string" && a.startsWith(String(v).replace("%", "")));
  for (const n of ["order", "select", "or", "not", "contains", "overlaps", "ilike"]) q[n] = () => q;
  q.limit = (n: number) => ((limite = n), q);
  q.maybeSingle = async () => {
    const r = rodar();
    return { data: (r.data as Linha[] | null)?.[0] ?? null, error: r.error };
  };
  q.single = q.maybeSingle;
  q.then = (ok: (r: unknown) => unknown, ko?: (e: unknown) => unknown) => Promise.resolve().then(rodar).then(ok, ko);
  return q;
}

const admin = {
  from: (t: string) => ({
    select: () => consulta(t, "select"),
    insert: (v: Linha) => consulta(t, "insert", v),
    update: (v: Linha) => consulta(t, "update", v),
  }),
  rpc: async (nome: string, a: Linha) => {
    const error = falhar(`rpc:${nome === "emit_event" ? a.p_event_type : nome}`);
    if (error) return { data: null, error };
    if (nome === "emit_event") {
      tabela("event_log").push({
        id: `ev-${++seq}`,
        organization_id: a.p_organization_id,
        event_type: a.p_event_type,
        entity_kind: a.p_entity_kind,
        entity_id: a.p_entity_id,
      });
    }
    if (nome === "fn_upsert_wa_contact") return { data: "contato-1", error: null };
    if (nome === "fn_upsert_wa_conversation") return { data: "conversa-1", error: null };
    return { data: null, error: null };
  },
} as never;

const pedidos = () => tabela("event_log").filter((e) => e.event_type === "ai_agent.dispatch_requested").length;
const avisos = () => tabela("agent_inbox_items").filter((a) => a.kind === "cliente_sem_resposta_na_queda").length;
const marcas = () => tabela("efeitos_da_entrada");
const envelhecerMarcas = () => marcas().forEach((m) => (m.iniciado_em = minAtras(3)));

function mensagem(extra: Linha = {}) {
  const m = {
    id: "msg-1",
    organization_id: ORG,
    conversation_id: "conversa-1",
    contact_id: "contato-1",
    channel_session_id: "sessao-1",
    external_id: "WA1",
    direction: "inbound",
    type: "text",
    body: "quero um orçamento",
    sent_at: minAtras(3),
    created_at: minAtras(3),
    metadata: {},
    conversations: { is_group: false, channel: "whatsapp" },
    ...extra,
  };
  tabela("messages").push(m);
  return m;
}
const entrada = (texto = "quero um orçamento") => ({
  organizationId: ORG,
  contactId: "contato-1",
  conversationId: "conversa-1",
  messageId: "msg-1",
  channelSessionId: "sessao-1",
  texto,
  nomeDoContato: null,
  origem: "teste",
});

beforeEach(() => {
  vi.useFakeTimers({ now: AGORA, toFake: ["Date"] });
  seq = 0;
  falhas = {};
  banco = {
    contacts: [{ id: "contato-1", organization_id: ORG, phone_number: "+5531988887777", is_blocked: false }],
    conversations: [{ id: "conversa-1", organization_id: ORG, last_message_at: null }],
    channel_sessions: [
      { id: "sessao-1", organization_id: ORG, provider: "uazapi", phone_number: "+5531999990000", archived_at: null, cria_negocio: false },
    ],
  };
  for (const n of ["info", "warn", "error"] as const) vi.spyOn(logger, n).mockImplementation(() => undefined);
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("o efeito que o banco recusou é refeito uma vez só", () => {
  it("o pedido de resposta que falhou fica anotado, e o cron o refaz sem repetir", async () => {
    mensagem();
    falhas["rpc:ai_agent.dispatch_requested"] = 1;
    await aplicarEfeitosPosEntrada(admin, entrada());
    expect(pedidos()).toBe(0);
    expect(marcas()).toMatchObject([{ message_id: "msg-1", pendentes: ["despacho"], concluido_em: null }]);

    envelhecerMarcas();
    expect(await refazerEfeitosPendentes(admin, AGORA, "r")).toEqual({ efeitos_refeitos: 1, efeitos_ainda_falhando: 0 });
    expect(pedidos()).toBe(1);
    await refazerEfeitosPendentes(admin, AGORA, "r");
    await aplicarEfeitosPosEntrada(admin, entrada());
    expect(pedidos()).toBe(1);
  });

  it("o PARE que o banco não gravou é gravado depois, sem pedir resposta de novo", async () => {
    mensagem({ body: "PARE" });
    falhas["contacts:update"] = 1;
    await aplicarEfeitosPosEntrada(admin, entrada("PARE"));
    expect(banco.contacts![0]!.is_blocked).toBe(false);
    expect(marcas()[0]!.pendentes).toEqual(["opt_out"]);
    const antes = pedidos();

    envelhecerMarcas();
    await refazerEfeitosPendentes(admin, AGORA, "r");
    expect(banco.contacts![0]!.is_blocked).toBe(true);
    expect(pedidos()).toBe(antes);
  });

  it("controle: entrada normal conclui a marca e o cron não tem o que fazer", async () => {
    mensagem();
    await aplicarEfeitosPosEntrada(admin, entrada());
    expect(pedidos()).toBe(1);
    expect(marcas()[0]!.concluido_em).not.toBeNull();
    envelhecerMarcas();
    expect((await refazerEfeitosPendentes(admin, AGORA, "r")).efeitos_refeitos).toBe(0);
  });

  it("nem a marca pôde ser gravada: a entrada lança, para o provedor reentregar", async () => {
    mensagem();
    falhas["rpc:ai_agent.dispatch_requested"] = 1;
    falhas["efeitos_da_entrada:insert"] = 2;
    await expect(aplicarEfeitosPosEntrada(admin, entrada())).rejects.toThrow("efeitos_da_entrada");
  });
});

describe("a entrega que caiu no meio", () => {
  const cair = (extra: Linha = {}) =>
    marcas().push({ message_id: "msg-1", organization_id: ORG, iniciado_em: minAtras(3), concluido_em: null, pendentes: null, tentativas: 0, ...extra });

  it("sem pedido de resposta: pede agora", async () => {
    mensagem();
    cair();
    await refazerEfeitosPendentes(admin, AGORA, "r");
    expect(pedidos()).toBe(1);
  });

  it("com o pedido já na fila: não pede outro", async () => {
    mensagem();
    cair();
    tabela("event_log").push({ id: "e", organization_id: ORG, entity_kind: "message", entity_id: "msg-1", event_type: "ai_agent.dispatch_requested" });
    await refazerEfeitosPendentes(admin, AGORA, "r");
    expect(pedidos()).toBe(1);
    expect(marcas()[0]!.concluido_em).not.toBeNull();
  });

  it("alguém já respondeu depois: ninguém responde por cima", async () => {
    mensagem();
    cair();
    mensagem({ id: "saida", external_id: "WA2", direction: "outbound", created_at: minAtras(1) });
    await refazerEfeitosPendentes(admin, AGORA, "r");
    expect(pedidos()).toBe(0);
    expect(avisos()).toBe(0);
  });

  it("com mais de 10 minutos: aviso na Central, sem resposta da IA", async () => {
    mensagem({ sent_at: minAtras(11), created_at: minAtras(11) });
    cair();
    await refazerEfeitosPendentes(admin, AGORA, "r");
    expect(pedidos()).toBe(0);
    expect(avisos()).toBe(1);
  });
});

describe("o arquivo de webhook dos outros canais é relido", () => {
  const evento = (minutos: number, extra: Linha = {}) => ({
    EventType: "messages",
    token: "[redigido]",
    owner: "5531999990000",
    message: {
      messageid: "WA9",
      id: "5531999990000:WA9",
      chatid: "5531988887777@s.whatsapp.net",
      sender: "5531988887777@s.whatsapp.net",
      fromMe: false,
      isGroup: false,
      messageType: "Conversation",
      type: "text",
      text: "oi, tem vaga?",
      messageTimestamp: AGORA.getTime() - minutos * 60_000,
      ...extra,
    },
    chat: { phone: "+55 31 98888-7777", wa_chatid: "5531988887777@s.whatsapp.net" },
  });
  const arquivar = (payload: unknown, extra: Linha = {}) =>
    tabela("webhook_events_log").push({
      id: `log-${++seq}`,
      organization_id: ORG,
      channel_session_id: "sessao-1",
      provider: "uazapi",
      status: "error",
      error_message: "transitoria: 57014",
      attempts: 0,
      received_at: minAtras(3),
      payload_parsed: payload,
      ...extra,
    });
  const novas = () => tabela("messages").filter((m) => m.external_id === "WA9");

  it("a mensagem recusada entra e pede resposta uma vez, mesmo com duas linhas do mesmo evento", async () => {
    arquivar(evento(3));
    arquivar(evento(3), { status: "received", error_message: null });
    const r = await reprocessarArquivoDosCanais(admin, AGORA, "r");
    expect(r).toMatchObject({ lidas: 2, processadas: 2, ainda_falhando: 0 });
    expect(novas()).toHaveLength(1);
    expect(pedidos()).toBe(1);
    expect((await reprocessarArquivoDosCanais(admin, AGORA, "r")).lidas).toBe(0);
  });

  it("com mais de 10 minutos entra na conversa com aviso, e sem IA nem automação", async () => {
    arquivar(evento(40), { received_at: minAtras(40) });
    await reprocessarArquivoDosCanais(admin, AGORA, "r");
    // A marca `historico_importado` é a que cala os gatilhos do banco.
    expect(novas()).toMatchObject([{ metadata: { historico_importado: "true", entrada_tardia: true } }]);
    expect(pedidos()).toBe(0);
    expect(avisos()).toBe(1);
  });

  it("saída tardia feita no aparelho entra sem pausar a IA", async () => {
    arquivar(evento(40, { fromMe: true }), { received_at: minAtras(40) });
    await reprocessarArquivoDosCanais(admin, AGORA, "r");
    expect(novas()).toMatchObject([{ direction: "outbound" }]);
    expect(banco.conversations![0]!.bot_active).toBeUndefined();
    expect(avisos()).toBe(0);
  });

  it("banco ainda fora: conta a tentativa e deixa para a próxima", async () => {
    arquivar(evento(3));
    falhas["messages:insert"] = 1;
    expect(await reprocessarArquivoDosCanais(admin, AGORA, "r")).toMatchObject({ processadas: 0, ainda_falhando: 1 });
    expect(tabela("webhook_events_log")[0]).toMatchObject({ status: "error", attempts: 1 });
    expect(await reprocessarArquivoDosCanais(admin, AGORA, "r")).toMatchObject({ processadas: 1 });
    expect(pedidos()).toBe(1);
  });

  it("confirmação de entrega, outra conexão e assinatura velha não são reaplicadas", async () => {
    arquivar({ ...evento(3), EventType: "messages_update" }, { status: "received" });
    arquivar({ ...evento(3), owner: "5511911112222" }, { status: "received" });
    arquivar(evento(3), { status: "error", error_message: "bad_token" });
    await reprocessarArquivoDosCanais(admin, AGORA, "r");
    expect(novas()).toHaveLength(0);
    expect(tabela("webhook_events_log")[2]!.attempts).toBe(0);
  });
});
