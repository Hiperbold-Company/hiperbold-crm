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
import { TITULO_DO_PEDIDO_DE_SAIDA_PENDENTE } from "@/lib/channels/avisos-da-retomada";
import { conferirEfeitosDaRepetida, refazerEfeitosPendentes } from "@/lib/channels/refazer-efeitos";
import { MAX_TENTATIVAS, reprocessarArquivoDeWebhooks } from "@/lib/channels/reprocessar-arquivo-de-webhook";
import { reprocessarArquivoDosCanais } from "@/lib/channels/reprocessar-canais";
import { limparCacheDoNumeroInterno } from "@/lib/escalacao/numero-interno-de-aviso";
import { MENSAGEM_QUE_NAO_ENTROU } from "@/lib/event-log/aviso-de-evento-morto";
import { logger } from "@/lib/logger";
import { dispatchWahaEvent } from "@/lib/waha/ingest";

type Linha = Record<string, unknown>;
const ORG = "org-1";
const AGORA = new Date("2026-12-22T15:00:00.000Z");
const minAtras = (n: number) => new Date(AGORA.getTime() - n * 60_000).toISOString();

let banco: Record<string, Linha[]>;
/** Chave `tabela:operação` ou `rpc:<evento>` → quantas vezes ainda falha. */
let falhas: Record<string, number>;
let seq = 0;
/** Mensagens que o banco recusa sempre, uma a uma, com o banco de pé. */
let recusadas: Set<string>;
let rpcs: Array<{ nome: string; args: Linha }>;
let apagados: Set<string>;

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
  const ordem: string[] = [];
  let limite = Infinity;
  const rodar = () => {
    const error = falhar(`${t}:${op}`);
    if (error) return { data: null, error };
    if (op === "insert" && t === "messages" && recusadas.has(String(valores?.external_id))) {
      return { data: null, error: { code: "40001", message: "conflito só desta linha" } };
    }
    if (op === "insert") {
      const nova: Linha = { id: `${t}-${++seq}`, created_at: new Date().toISOString(), ...valores };
      if (t === "efeitos_da_entrada") Object.assign(nova, { tentativas: 0, concluido_em: null, iniciado_em: new Date().toISOString() }, valores);
      if (tabela(t).some((l) => UNICOS[t]?.(nova, l))) return { data: null, error: { code: "23505", message: "dup" } };
      tabela(t).push(nova);
      return { data: [nova], error: null };
    }
    const achadas = tabela(t)
      .filter((l) => filtros.every((f) => f(l)))
      .sort((a, b) => {
        for (const c of ordem) if (a[c] !== b[c]) return (a[c] as string) < (b[c] as string) ? -1 : 1;
        return 0;
      })
      .slice(0, limite);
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
  q.order = (c: string) => (ordem.push(c), q);
  q.or = (expr: string) => {
    // Só a forma que a retomada usa: `col.is.null,col.gt.valor`. As outras seguem sem efeito.
    const m = /^(\w+)\.is\.null,\1\.gt\."(.+)"$/.exec(expr);
    if (m) filtros.push((l) => l[m[1]!] == null || Date.parse(String(l[m[1]!])) > Date.parse(m[2]!));
    return q;
  };
  for (const n of ["select", "not", "contains", "overlaps", "ilike"]) q[n] = () => q;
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
    rpcs.push({ nome, args: a });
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
    if (nome === "fn_titular_apagado_a_pedido") return { data: apagados.has(String(a.p_telefone)), error: null };
    if (nome === "fn_responder_caso_por_whatsapp") return { data: "accepted", error: null };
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
  recusadas = new Set();
  rpcs = [];
  apagados = new Set();
  limparCacheDoNumeroInterno();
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
    mensagem({ id: "saida", external_id: "WA2", direction: "outbound", created_at: minAtras(1), sent_at: minAtras(1) });
    await refazerEfeitosPendentes(admin, AGORA, "r");
    expect(pedidos()).toBe(0);
    expect(avisos()).toBe(0);
  });

  it("resposta escrita ANTES da pergunta e retomada depois dela não conta: a IA responde", async () => {
    mensagem({ sent_at: minAtras(4) });
    cair();
    mensagem({ id: "saida", external_id: "WA2", direction: "outbound", created_at: minAtras(1), sent_at: minAtras(8) });
    await refazerEfeitosPendentes(admin, AGORA, "r");
    expect(pedidos()).toBe(1);
  });

  it("controle: a escrita depois da pergunta conta, e a que ainda está na fila (sem hora de envio) também", async () => {
    for (const sent_at of [minAtras(2), null]) {
      mensagem({ sent_at: minAtras(4) });
      cair();
      mensagem({ id: "saida", external_id: "WA2", direction: "outbound", created_at: minAtras(1), sent_at });
      await refazerEfeitosPendentes(admin, AGORA, "r");
      expect(pedidos()).toBe(0);
      for (const t of ["messages", "efeitos_da_entrada"]) tabela(t).length = 0;
    }
  });

  it("a nossa resposta que falhou não conta: a IA ainda deve responder", async () => {
    mensagem();
    cair();
    mensagem({ id: "saida", external_id: null, direction: "outbound", status: "failed", created_at: minAtras(1) });
    await refazerEfeitosPendentes(admin, AGORA, "r");
    expect(pedidos()).toBe(1);
  });

  const jaPediu = () =>
    tabela("event_log").push({ id: "e", organization_id: ORG, entity_kind: "message", entity_id: "msg-1", event_type: "ai_agent.dispatch_requested" });

  it("PARE com o pedido de resposta já na fila: o bloqueio ainda é gravado", async () => {
    mensagem({ body: "PARE" });
    cair();
    jaPediu();
    await refazerEfeitosPendentes(admin, AGORA, "r");
    expect(banco.contacts![0]!.is_blocked).toBe(true);
    expect(pedidos()).toBe(1);
  });

  it("PARE sem marca nenhuma: a reentrega abre a marca só do pedido de sair", async () => {
    mensagem({ body: "PARE" });
    jaPediu();
    const alvo = { organizationId: ORG, channelSessionId: "sessao-1", externalId: "WA1" };
    await conferirEfeitosDaRepetida(admin, alvo);
    expect(marcas()).toMatchObject([{ pendentes: ["opt_out"] }]);
    envelhecerMarcas();
    await refazerEfeitosPendentes(admin, AGORA, "r");
    expect(banco.contacts![0]!.is_blocked).toBe(true);
    // Alguém desbloqueou depois: a marca concluída não reabre.
    banco.contacts![0]!.is_blocked = false;
    await conferirEfeitosDaRepetida(admin, alvo);
    expect(marcas()[0]!.concluido_em).not.toBeNull();
  });

  it("desistiu do PARE: o aviso diz que é um pedido para sair", async () => {
    mensagem({ body: "PARE" });
    cair({ pendentes: ["opt_out"], tentativas: 19 });
    falhas["contacts:update"] = 1;
    await refazerEfeitosPendentes(admin, AGORA, "r");
    expect(tabela("agent_inbox_items")).toMatchObject([
      { title: TITULO_DO_PEDIDO_DE_SAIDA_PENDENTE, ref_id: "conversa-1", severity: "critical" },
    ]);
  });

  it("três marcas que só elas falham não param a quarta", async () => {
    for (const n of ["a", "b", "c", "d"]) {
      mensagem({ id: `m-${n}`, external_id: `E-${n}` });
      marcas().push({ message_id: `m-${n}`, organization_id: ORG, iniciado_em: minAtras(5), concluido_em: null, pendentes: ["despacho"], tentativas: 0 });
    }
    falhas["rpc:ai_agent.dispatch_requested"] = 3;
    expect(await refazerEfeitosPendentes(admin, AGORA, "r")).toEqual({ efeitos_refeitos: 1, efeitos_ainda_falhando: 3 });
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
  const doAparelho = (o: { fromMe: boolean; minutos?: number; body?: string }) => ({
    event: "message.any",
    session: "s",
    payload: {
      id: `${o.fromMe}_5531988887777@c.us_3EB0${o.fromMe ? "SAI" : "ENT"}`,
      from: "5531988887777@c.us",
      ...(o.fromMe ? { to: "5531988887777@c.us" } : {}),
      fromMe: o.fromMe,
      type: "chat",
      body: o.body ?? "Te ligo já",
      hasMedia: false,
      timestamp: Math.floor((AGORA.getTime() - (o.minutos ?? 3) * 60_000) / 1000),
    },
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

  it("saída tardia feita no aparelho pausa a IA pelo prazo que sobra da hora dela", async () => {
    arquivar(evento(40, { fromMe: true }), { received_at: minAtras(40) });
    await reprocessarArquivoDosCanais(admin, AGORA, "r");
    expect(novas()).toMatchObject([{ direction: "outbound" }]);
    // 60 minutos contados da mensagem: faltam 20.
    expect(banco.conversations![0]!.bot_silenced_until).toBe(minAtras(-20));
    expect(avisos()).toBe(0);
  });

  it.each(["retomada_em", "confirmada_em"])("alguém devolveu a conversa à IA depois da saída (%s): a retomada não pausa de novo", async (marca) => {
    banco.conversations![0]![marca] = minAtras(5);
    arquivar(evento(40, { fromMe: true }), { received_at: minAtras(40) });
    await reprocessarArquivoDosCanais(admin, AGORA, "r");
    expect(novas()).toHaveLength(1);
    expect(banco.conversations![0]!.bot_silenced_until).toBeUndefined();
  });

  it("eco do nosso envio que caiu sem gravar o id não é gente respondendo", async () => {
    mensagem({ id: "nossa", external_id: null, direction: "outbound", sent_via: "ai", status: "failed", body: "oi, tem vaga?", created_at: minAtras(40) });
    arquivar(evento(40, { fromMe: true, wasSentByApi: true }), { received_at: minAtras(40) });
    await reprocessarArquivoDosCanais(admin, AGORA, "r");
    expect(banco.conversations![0]!.bot_silenced_until).toBeUndefined();
  });

  it("saída retomada recente não zera as não lidas de quem escreveu depois", async () => {
    banco.conversations![0]!.last_message_at = minAtras(1);
    arquivar(evento(5, { fromMe: true }), { received_at: minAtras(5) });
    await reprocessarArquivoDosCanais(admin, AGORA, "r");
    expect(novas()).toHaveLength(1);
    expect(rpcs.filter((r) => r.nome === "fn_mark_conversation_message")).toHaveLength(0);
  });

  it("três linhas que só elas falham não param a da outra empresa, e vão para o fim da fila", async () => {
    for (const id of ["R1", "R2", "R3"]) {
      recusadas.add(id);
      arquivar(evento(3, { messageid: id }), { received_at: minAtras(4) });
    }
    arquivar(evento(3), { received_at: minAtras(3) });
    expect(await reprocessarArquivoDosCanais(admin, AGORA, "r")).toMatchObject({ processadas: 1, ainda_falhando: 3 });
    // Com o banco caindo na rodada seguinte, só três são tentadas: a nova está entre elas.
    arquivar(evento(3, { messageid: "BOA" }), { id: "nova", received_at: minAtras(2.5) });
    falhas["messages:insert"] = 99;
    await reprocessarArquivoDosCanais(admin, AGORA, "r");
    expect(tabela("webhook_events_log").find((l) => l.id === "nova")!.attempts).toBe(1);
  });

  it("controle: com o banco fora, a rodada para na terceira linha", async () => {
    for (const id of ["A", "B", "C", "D"]) arquivar(evento(3, { messageid: id }));
    falhas["messages:insert"] = 99;
    await reprocessarArquivoDosCanais(admin, AGORA, "r");
    expect(tabela("webhook_events_log").map((l) => l.attempts)).toEqual([1, 1, 1, 0]);
  });

  it("corpo que nunca vai entrar também avisa a equipe", async () => {
    arquivar({ EventType: 5, message: "x" });
    expect(await reprocessarArquivoDosCanais(admin, AGORA, "r")).toMatchObject({ desistidas: 1 });
    expect(tabela("agent_inbox_items")).toMatchObject([{ title: MENSAGEM_QUE_NAO_ENTROU.titulo }]);
  });

  describe("titular apagado a pedido (LGPD)", () => {
    beforeEach(() => apagados.add("+5531988887777"));

    it("a linha antiga não recria o contato, em UAZAPI e na WAHA", async () => {
      banco.contacts = [];
      arquivar(evento(40), { received_at: minAtras(40) });
      tabela("channel_sessions").push({ id: "sessao-w", organization_id: ORG, provider: "waha", waha_session_name: "s", archived_at: null });
      arquivar(doAparelho({ fromMe: false }), { provider: "waha", channel_session_id: "sessao-w", status: "received" });
      arquivar(doAparelho({ fromMe: true }), { provider: "waha", channel_session_id: "sessao-w", status: "received" });
      expect(await reprocessarArquivoDosCanais(admin, AGORA, "r")).toMatchObject({ processadas: 3 });
      expect(rpcs.some((r) => r.nome === "fn_upsert_wa_contact")).toBe(false);
      expect(tabela("messages")).toHaveLength(0);
    });

    it("controle: quem voltou a escrever por conta própria continua entrando", async () => {
      Object.assign(banco.contacts![0]!, { created_at: minAtras(60), is_anonymized: false });
      arquivar(evento(3));
      await reprocessarArquivoDosCanais(admin, AGORA, "r");
      expect(novas()).toHaveLength(1);
    });
  });

  describe("a resposta dada pelo aparelho no canal por QR", () => {
    const daSessao = { provider: "waha", channel_session_id: "sessao-w", status: "received", received_at: minAtras(40) };
    beforeEach(() => {
      tabela("channel_sessions").push({ id: "sessao-w", organization_id: ORG, provider: "waha", waha_session_name: "s", archived_at: null });
    });

    it("entra na conversa e pausa a IA pela hora dela", async () => {
      arquivar(doAparelho({ fromMe: true, minutos: 40 }), daSessao);
      await reprocessarArquivoDosCanais(admin, AGORA, "r");
      expect(tabela("messages")).toMatchObject([{ direction: "outbound", metadata: { entrada_tardia: true } }]);
      expect(banco.conversations![0]!.bot_silenced_until).toBe(minAtras(-20));
    });

    it.each(["#off", "#on"])("%s entra como texto e não é reaplicado", async (comando) => {
      Object.assign(banco.conversations![0]!, { ai_agent_id: "ag", bot_silenced_until: null });
      arquivar(doAparelho({ fromMe: true, minutos: 40, body: comando }), daSessao);
      await reprocessarArquivoDosCanais(admin, AGORA, "r");
      expect(tabela("messages")).toHaveLength(1);
      expect(banco.conversations![0]!.bot_silenced_until).not.toBe("infinity");
    });
  });

  describe("a resposta dada por fora na Zernio", () => {
    const saida = (texto: string) => ({
      id: "evt-s", event: "message.sent", account: { id: "acc" },
      message: {
        id: "m-s", platformMessageId: "wamid.S", conversationId: "thread-1", platform: "whatsapp",
        direction: "outgoing", text: texto, attachments: [], sentAt: minAtras(40), sender: { phoneNumber: "+5531999990000" },
      },
      conversation: { id: "thread-1", participantId: "5531988887777" },
    });
    beforeEach(() => {
      tabela("channel_sessions").push({ id: "sessao-z", organization_id: ORG, provider: "zernio", zernio_account_id: "acc", archived_at: null });
      // O nosso envio que saiu e caiu antes de gravar o id do provedor.
      mensagem({ id: "nossa", external_id: null, direction: "outbound", sent_via: "ai", status: "failed", body: "resposta da IA", created_at: minAtras(40) });
    });

    it.each([
      ["resposta da IA", undefined],
      ["Oi, aqui é a Ana", minAtras(-20)],
    ])("%s", async (texto, silencio) => {
      arquivar(saida(texto), { provider: "zernio", channel_session_id: "sessao-z", received_at: minAtras(40) });
      await reprocessarArquivoDosCanais(admin, AGORA, "r");
      expect(tabela("messages").some((m) => m.external_id === "wamid.S")).toBe(true);
      expect(banco.conversations![0]!.bot_silenced_until).toBe(silencio);
    });
  });

  it("número interno responde ao caso pela UAZAPI: consome, sem conversa e sem IA", async () => {
    banco.config_aviso_de_caso = [
      { organization_id: ORG, telefone_destino: "+5531988887777", channel_session_id: "sessao-1", ligado: true, resposta_whatsapp_habilitada: true, destino_modo: "fixo" },
    ];
    arquivar(evento(3, { text: "RESPONDER 3f0e8a52-6c1d-4b7e-9a30-2d5b8c7f1e64 Pode confirmar" }));
    await reprocessarArquivoDosCanais(admin, AGORA, "r");
    expect(rpcs.filter((r) => r.nome === "fn_responder_caso_por_whatsapp")).toMatchObject([
      { args: { p_session: "sessao-1", p_case: "3f0e8a52-6c1d-4b7e-9a30-2d5b8c7f1e64", p_body: "Pode confirmar" } },
    ]);
    expect(rpcs.some((r) => r.nome === "fn_upsert_wa_contact" || r.nome === "fn_upsert_wa_conversation")).toBe(false);
    expect(novas()).toHaveLength(0);
    expect(pedidos()).toBe(0);
  });

  it("controle: o mesmo texto vindo de um cliente é mensagem comum", async () => {
    banco.config_aviso_de_caso = [
      { organization_id: ORG, telefone_destino: "+5531900000000", channel_session_id: "sessao-1", ligado: true, resposta_whatsapp_habilitada: true, destino_modo: "fixo" },
    ];
    arquivar(evento(3, { text: "RESPONDER 3f0e8a52-6c1d-4b7e-9a30-2d5b8c7f1e64 Pode confirmar" }));
    await reprocessarArquivoDosCanais(admin, AGORA, "r");
    expect(rpcs.some((r) => r.nome === "fn_responder_caso_por_whatsapp")).toBe(false);
    expect(novas()).toHaveLength(1);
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

/**
 * GRUPO ligado, com a IA liberada nele. A mesma régua da conversa individual: mensagem velha
 * que volta pelo cron não acorda ninguém, e a repetida ganha só o efeito que faltou.
 */
describe("mensagem de grupo que volta depois", () => {
  const GRUPO = "120363000000000001@g.us";
  const ID = `false_${GRUPO}_3EB0CCC_5531988887777@c.us`;
  const SESSAO = { id: "sessao-1", organization_id: ORG, waha_session_name: "s1" };
  const conversa = () => tabela("conversations").find((c) => c.id === "cv-g")!;
  const carimbos = () => rpcs.filter((r) => r.nome === "fn_mark_conversation_message").map((r) => r.args);
  const midias = () => tabela("event_log").filter((e) => e.event_type === "media.persist_requested").length;

  function chega(o: { timestamp?: number | null; recebidaEm?: string; midia?: boolean } = {}) {
    const timestamp = o.timestamp === undefined ? Date.parse(minAtras(3)) / 1000 : o.timestamp;
    return dispatchWahaEvent(
      admin,
      SESSAO as never,
      {
        event: "message.any",
        session: "s1",
        payload: {
          id: ID,
          from: GRUPO,
          fromMe: false,
          participant: "5531988887777@c.us",
          body: "alguém consegue ver?",
          ...(timestamp === null ? {} : { timestamp }),
          ...(o.midia ? { hasMedia: true, media: { url: "https://waha.local/f.jpg", mimetype: "image/jpeg" } } : {}),
        },
      } as never,
      "req",
      ...(o.recebidaEm ? [{ recebidaEm: o.recebidaEm }] : []),
    );
  }
  /** A primeira entrega gravou a linha, e a resposta do banco se perdeu: nenhum efeito rodou. */
  const gravadaSemEfeitos = (extra: Linha = {}) =>
    mensagem({ id: "msg-g", conversation_id: "cv-g", contact_id: "ct-g", external_id: ID, body: "alguém consegue ver?", ...extra });

  beforeEach(() => {
    tabela("conversations").push({ id: "cv-g", organization_id: ORG, is_group: true, status: "open", last_message_at: minAtras(60) });
    banco.channel_session_groups = [
      {
        id: "g-1", organization_id: ORG, channel_session_id: "sessao-1", group_chat_id: GRUPO, enabled: true,
        subject: "Equipe", contact_id: "ct-g", conversation_id: "cv-g", ia_responde: true,
      },
    ];
  });

  it("dentro de 10 minutos: a IA é acionada e a conversa encerrada reabre", async () => {
    conversa().status = "closed";
    await chega({ recebidaEm: minAtras(2) });
    expect(pedidos()).toBe(1);
    expect(conversa().status).toBe("open");
    expect(tabela("messages")[0]!.metadata).not.toHaveProperty("entrada_tardia");
  });

  it("depois de 10 minutos: entra marcada, sem acionar a IA e sem reabrir", async () => {
    conversa().status = "closed";
    await chega({ timestamp: Date.parse(minAtras(30)) / 1000, recebidaEm: minAtras(29) });
    expect(tabela("messages")).toEqual([
      expect.objectContaining({ conversation_id: "cv-g", metadata: expect.objectContaining({ entrada_tardia: true, historico_importado: "true" }) }),
    ]);
    expect(pedidos()).toBe(0);
    expect(conversa().status).toBe("closed");
    expect(carimbos()).toEqual([expect.objectContaining({ p_conv: "cv-g", p_at: minAtras(30) })]);
  });

  it("tardia mais velha que a última da conversa: não volta a lista atrás", async () => {
    conversa().last_message_at = minAtras(5);
    await chega({ timestamp: Date.parse(minAtras(30)) / 1000, recebidaEm: minAtras(29) });
    expect(tabela("messages")).toHaveLength(1);
    expect(carimbos()).toEqual([]);
  });

  it("sem hora própria, vale a hora em que o provedor entregou", async () => {
    await chega({ timestamp: null, recebidaEm: minAtras(29) });
    expect(tabela("messages")[0]).toMatchObject({ sent_at: minAtras(29), metadata: { entrada_tardia: true } });
    expect(pedidos()).toBe(0);
  });

  it("ao vivo nunca é tardia, por mais velha que seja a hora dela", async () => {
    await chega({ timestamp: Date.parse(minAtras(30)) / 1000 });
    expect(pedidos()).toBe(1);
  });

  it("repetida cujos efeitos não rodaram: reabre, carimba, pede a mídia e a IA, uma vez só", async () => {
    gravadaSemEfeitos({ media_url: "https://waha.local/f.jpg" });
    conversa().status = "closed";
    await chega({ recebidaEm: minAtras(2), midia: true });
    expect(tabela("messages")).toHaveLength(1);
    expect(conversa().status).toBe("open");
    expect(carimbos()).toEqual([expect.objectContaining({ p_conv: "cv-g", p_at: minAtras(3) })]);
    expect([midias(), pedidos()]).toEqual([1, 1]);

    conversa().last_message_at = minAtras(3);
    await chega({ recebidaEm: minAtras(2), midia: true });
    expect(carimbos()).toHaveLength(1);
    expect([midias(), pedidos()]).toEqual([1, 1]);
  });

  it.each<[string, () => void]>([
    ["acabou de ser gravada (os dois webhooks do mesmo envio)", () => gravadaSemEfeitos({ created_at: AGORA.toISOString() })],
    ["já passou de 10 minutos", () => gravadaSemEfeitos({ sent_at: minAtras(30), created_at: minAtras(29) })],
    ["entrou como tardia", () => gravadaSemEfeitos({ metadata: { entrada_tardia: true } })],
    [
      "alguém já respondeu no grupo",
      () => {
        gravadaSemEfeitos();
        mensagem({ id: "resp", conversation_id: "cv-g", external_id: "R1", direction: "outbound", status: "sent", sent_at: minAtras(1), created_at: minAtras(1) });
      },
    ],
  ])("repetida que %s: a IA não é acionada", async (_nome, preparar) => {
    preparar();
    await chega({ recebidaEm: minAtras(2) });
    expect(pedidos()).toBe(0);
  });

  it("repetida de uma conversa que alguém encerrou depois dela: não reabre", async () => {
    gravadaSemEfeitos();
    Object.assign(conversa(), { status: "closed", service_closed_at: minAtras(1) });
    await chega({ recebidaEm: minAtras(2) });
    expect(conversa().status).toBe("closed");
    expect(carimbos()).toEqual([]);
  });

  it("não deu para ler se o grupo está ligado: a etapa fica escrita para o cron", async () => {
    falhas["channel_session_groups:select"] = 1;
    await expect(chega()).rejects.toMatchObject({ name: "FalhaTransitoriaDeIngestao", etapa: "leitura do grupo" });
    expect(tabela("messages")).toEqual([]);
  });

  describe("quem escreveu pediu para ser apagado", () => {
    beforeEach(() => apagados.add("+5531988887777"));
    const intocada = () => {
      expect(rpcs.filter((r) => r.nome !== "fn_titular_apagado_a_pedido")).toEqual([]);
      expect(conversa()).toMatchObject({ status: "closed", last_message_at: minAtras(60) });
    };

    it("retomada, ainda que recente: não é gravada, e a conversa não muda", async () => {
      conversa().status = "closed";
      await chega({ recebidaEm: minAtras(2) });
      expect(tabela("messages")).toEqual([]);
      intocada();
    });

    it("repetida: os efeitos também não são refeitos", async () => {
      gravadaSemEfeitos();
      conversa().status = "closed";
      await chega({ recebidaEm: minAtras(2) });
      intocada();
    });

    it("ao vivo entra: escreveu de novo por conta própria", async () => {
      await chega();
      expect(tabela("messages")).toHaveLength(1);
    });

    it("outro participante do mesmo grupo entra", async () => {
      apagados = new Set(["+5531900000000"]);
      await chega({ recebidaEm: minAtras(2) });
      expect(tabela("messages")).toHaveLength(1);
    });

    it("a consulta falhou: espera a próxima rodada, sem gravar; em grupo desligado, nem consulta", async () => {
      falhas["rpc:fn_titular_apagado_a_pedido"] = 1;
      await expect(chega({ recebidaEm: minAtras(2) })).rejects.toMatchObject({ name: "FalhaTransitoriaDeIngestao" });
      expect(tabela("messages")).toEqual([]);

      tabela("channel_session_groups")[0]!.enabled = false;
      falhas["rpc:fn_titular_apagado_a_pedido"] = 1;
      await chega({ recebidaEm: minAtras(2) });
      expect(falhas["rpc:fn_titular_apagado_a_pedido"]).toBe(1);
    });
  });

  describe("tardia sem resposta avisa a equipe", () => {
    const tardia = () => chega({ timestamp: Date.parse(minAtras(30)) / 1000, recebidaEm: minAtras(29) });

    it("grupo com a IA liberada: um aviso na conversa do grupo", async () => {
      await tardia();
      expect(avisos()).toBe(1);
      expect(tabela("agent_inbox_items")[0]).toMatchObject({ organization_id: ORG, ref_kind: "conversation", ref_id: "cv-g" });
    });

    it("repetida que passou dos 10 minutos sem nenhum efeito: também avisa", async () => {
      gravadaSemEfeitos({ sent_at: minAtras(30), created_at: minAtras(29) });
      await tardia();
      expect(avisos()).toBe(1);
      expect(pedidos()).toBe(0);
    });

    it("grupo sem a IA liberada, ou já respondido depois dela: nenhum aviso", async () => {
      tabela("channel_session_groups")[0]!.ia_responde = false;
      await tardia();
      expect(avisos()).toBe(0);

      banco.messages = [];
      tabela("channel_session_groups")[0]!.ia_responde = true;
      mensagem({ id: "resp", conversation_id: "cv-g", external_id: "R1", direction: "outbound", status: "sent", sent_at: minAtras(20), created_at: minAtras(20) });
      await tardia();
      expect(tabela("messages")).toHaveLength(2);
      expect(avisos()).toBe(0);
    });

    it("dentro do prazo quem responde é a IA: nenhum aviso", async () => {
      await chega({ recebidaEm: minAtras(2) });
      expect([avisos(), pedidos()]).toEqual([0, 1]);
    });
  });

  describe("o cron desiste", () => {
    const avisosDePerda = () => tabela("agent_inbox_items").filter((a) => a.title === MENSAGEM_QUE_NAO_ENTROU.titulo).length;
    function arquivar(error_message: string) {
      banco.webhook_events_log = [
        {
          id: "log-1", organization_id: ORG, channel_session_id: "sessao-1", provider: "waha", status: "error",
          attempts: MAX_TENTATIVAS - 1, error_message, received_at: minAtras(25),
          payload_parsed: {
            event: "message.any",
            session: "s1",
            payload: { id: ID, from: GRUPO, fromMe: false, body: "oi", timestamp: Date.parse(minAtras(25)) / 1000 },
          },
        },
      ];
    }

    it("sem saber se o grupo está ligado: morre sem o aviso de mensagem perdida", async () => {
      arquivar("transitoria: messages.insert: 57014 timeout");
      falhas["channel_session_groups:select"] = 1;
      expect((await reprocessarArquivoDeWebhooks(admin, AGORA, "req")).desistidas).toBe(1);
      expect(tabela("webhook_events_log")[0]).toMatchObject({ status: "dead" });
      expect(avisosDePerda()).toBe(0);
    });

    it("controle: grupo ligado que não gravou avisa, mesmo se a tentativa anterior parou na leitura", async () => {
      arquivar("transitoria: leitura do grupo: 57014 timeout");
      falhas["messages:insert"] = 1;
      expect((await reprocessarArquivoDeWebhooks(admin, AGORA, "req")).desistidas).toBe(1);
      expect(avisosDePerda()).toBe(1);
    });
  });
});
