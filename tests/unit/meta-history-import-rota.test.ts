import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * A ROTA do cron `meta-history-import` (D-172), executada de ponta a ponta com um banco falso.
 *
 * A rodada de verdade (`processarLoteDoHistorico`) roda inteira: o que se dubla é só o banco (que
 * guarda fila, lotes, mensagens e RPCs como o Postgres guardaria) e as bordas fora do histórico
 * (caminho ao vivo, auditoria, log). O que se mede é a contabilidade da rota:
 *
 *   1. a fila é lida SEM o payload, e a chamada pega um lote por organização;
 *   2. o lote retoma do `proximo` guardado em `resultado` pela fatia anterior;
 *   3. fatia sem avanço soma tentativa e, na 5ª, o lote é abandonado com `sem_avanco` e `payload = {}`;
 *   4. erro na 5ª tentativa abandona o lote com `payload = {}`;
 *   5. lote concluído esvazia o payload;
 *   6. sem lote pendente, nada é auditado.
 */

const SEGREDO = "segredo-do-historico";

const fora = vi.hoisted(() => ({
  auditar: vi.fn(),
  ingestMetaInbound: vi.fn(),
  ingestMetaEcho: vi.fn(),
}));

vi.mock("@/lib/env", () => ({ env: { INTERNAL_CRON_SECRET: "segredo-do-historico", INTERNAL_SECRET: "" } }));
vi.mock("@/lib/logger", () => ({
  logger: { info: () => undefined, warn: () => undefined, error: () => undefined, debug: () => undefined },
}));
vi.mock("@/lib/audit", () => ({ audit: (...a: unknown[]) => fora.auditar(...a) }));
vi.mock("@/lib/channels/meta/ingest", () => ({
  ingestMetaInbound: fora.ingestMetaInbound,
  ingestMetaEcho: fora.ingestMetaEcho,
}));
vi.mock("@/lib/escalacao/atendimento-manual", () => ({ pausarIaPorAtendimentoManual: vi.fn() }));
vi.mock("@/lib/channels/marcar-conversa", () => ({ marcarConversaComMensagem: vi.fn() }));
vi.mock("@/lib/channels/contato-por-telefone", () => ({ encontrarContatoPorTelefone: async () => null }));
vi.mock("@/lib/escalacao/numero-interno-de-aviso", () => ({ ehNumeroInternoDeAviso: async () => false }));

// ─── O banco falso ────────────────────────────────────────────────────────────

interface Lote {
  id: string;
  organization_id: string;
  channel_session_id: string;
  phone_number_id: string | null;
  tentativas: number;
  trava_ate: string | null;
  processado_em: string | null;
  erro: string | null;
  payload: unknown;
  resultado: unknown;
  recebido_em: string;
}

const banco = {
  lotes: [] as Lote[],
  /** O texto de cada `select` lido da fila (sem update). */
  selectsDaFila: [] as string[],
  mensagens: [] as Array<Record<string, unknown>>,
  /** A leitura da conexão "demora" este tanto (ms): simula banco lento até estourar a fatia. */
  atrasoDaSessao: 0,
  /** A pergunta do titular devolve lixo: a rodada lança (falha fechada). */
  titularQuebrado: false,
};

let avanco = 0;

function adminFalso() {
  const from = (tabela: string) => {
    const filtros: Array<[string, string, unknown]> = [];
    let operacao: "select" | "insert" | "update" = "select";
    let carga: unknown = null;
    let colunas = "";
    let selecionouDepois = false;
    const casa = (l: Record<string, unknown>) =>
      filtros.every(([op, col, v]) => {
        if (op === "in") return (v as unknown[]).includes(l[col]);
        if (op === "is") return (l[col] ?? null) === v;
        if (col.includes(".")) return true; // filtro na tabela embutida (organizations.status)
        return l[col] === v;
      });

    const executar = (): { data: unknown; error: unknown } => {
      if (tabela === "channel_sessions") {
        avanco += banco.atrasoDaSessao;
        return { data: { id: "s1", meta_phone_number_id: "pn-1" }, error: null };
      }
      if (tabela === "meta_historico_lotes") {
        if (operacao === "select") {
          banco.selectsDaFila.push(colunas);
          const linhas = banco.lotes
            .filter((l) => casa(l as unknown as Record<string, unknown>))
            .sort((a, b) => a.recebido_em.localeCompare(b.recebido_em))
            .map((l) => {
              // Devolve SÓ as colunas pedidas: payload só sai se a fila o pedir.
              const linha: Record<string, unknown> = { organizations: { status: "active" } };
              for (const c of colunas.split(",").map((s) => s.trim())) {
                if (c in l) linha[c] = (l as unknown as Record<string, unknown>)[c];
              }
              return linha;
            });
          return { data: linhas, error: null };
        }
        if (operacao === "update") {
          const alvo = banco.lotes.filter((l) => casa(l as unknown as Record<string, unknown>));
          for (const l of alvo) Object.assign(l, carga);
          if (selecionouDepois) {
            return { data: alvo.map((l) => ({ payload: l.payload, resultado: l.resultado })), error: null };
          }
          return { data: null, error: null };
        }
      }
      if (tabela === "messages") {
        if (operacao === "insert") {
          const linhas = (Array.isArray(carga) ? carga : [carga]) as Array<Record<string, unknown>>;
          if (linhas.some((l) => banco.mensagens.some((m) => m.external_id === l.external_id))) {
            return { data: null, error: { code: "23505", message: "duplicate" } };
          }
          const gravadas = linhas.map((l, i) => ({ ...l, id: `m-${banco.mensagens.length + i}` }));
          banco.mensagens.push(...gravadas);
          return { data: gravadas, error: null };
        }
        if (operacao === "update") return { data: null, error: null };
        return { data: banco.mensagens.filter(casa), error: null };
      }
      return { data: null, error: null };
    };

    const q: Record<string, unknown> = {
      select: (c?: string) => {
        if (operacao === "select") colunas = c ?? "";
        else selecionouDepois = true;
        return q;
      },
      insert: (linhas: unknown) => ((operacao = "insert"), (carga = linhas), q),
      update: (patch: unknown) => ((operacao = "update"), (carga = patch), q),
      eq: (col: string, v: unknown) => (filtros.push(["eq", col, v]), q),
      in: (col: string, v: unknown) => (filtros.push(["in", col, v]), q),
      is: (col: string, v: unknown) => (filtros.push(["is", col, v]), q),
      // A condição da trava (`trava_ate` vencida ou nula) é o que a fila já filtrou; aqui passa.
      or: () => q,
      order: () => q,
      limit: () => q,
      maybeSingle: async () => {
        const r = executar();
        return { data: Array.isArray(r.data) ? (r.data[0] ?? null) : r.data, error: r.error };
      },
      then: (ok: (v: unknown) => unknown, ko?: (e: unknown) => unknown) => Promise.resolve(executar()).then(ok, ko),
    };
    return q;
  };
  const rpc = async (nome: string) => {
    if (nome === "fn_titular_apagado_a_pedido") return { data: banco.titularQuebrado ? "talvez" : false, error: null };
    if (nome === "fn_upsert_wa_contact") return { data: "c1", error: null };
    if (nome === "fn_upsert_wa_conversation_importada") return { data: "conv1", error: null };
    return { data: null, error: null };
  };
  return { from, rpc };
}

vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => adminFalso() }));

import { GET } from "@/app/api/v1/cron/meta-history-import/route";

// ─── Lotes de exemplo ───────────────────────────────────────────────────────

const metadata = { display_phone_number: "15550783881", phone_number_id: "pn-1" };
const conversa = (wa: string, id: string) => ({
  id: wa,
  context: { wa_id: wa },
  messages: [{ from: wa, id, timestamp: "1739230955", type: "text", text: { body: "Olá" } }],
});
const payloadDeConversas = (...threads: unknown[]) => ({
  metadata,
  history: [{ metadata: { phase: 0, chunk_order: 1, progress: 100 }, threads }],
});

function lote(id: string, org: string, payload: unknown, extra: Partial<Lote> = {}): Lote {
  return {
    id,
    organization_id: org,
    channel_session_id: "s1",
    phone_number_id: "pn-1",
    tentativas: 0,
    trava_ate: null,
    processado_em: null,
    erro: null,
    payload,
    resultado: null,
    recebido_em: `2026-12-01T00:00:0${banco.lotes.length}Z`,
    ...extra,
  };
}

const chamar = () =>
  GET(new NextRequest("http://local/api/v1/cron/meta-history-import", { headers: { authorization: `Bearer ${SEGREDO}` } }));
const doLote = (id: string) => banco.lotes.find((l) => l.id === id)!;

beforeEach(() => {
  banco.lotes.length = 0;
  banco.selectsDaFila.length = 0;
  banco.mensagens.length = 0;
  banco.atrasoDaSessao = 0;
  banco.titularQuebrado = false;
  fora.auditar.mockReset();
  avanco = 0;
  const real = Date.now.bind(Date);
  vi.spyOn(Date, "now").mockImplementation(() => real() + avanco);
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("cron meta-history-import · a fila", () => {
  it("⭐ lê a fila SEM o payload e pega um lote por organização por chamada", async () => {
    banco.lotes.push(lote("a1", "org-A", payloadDeConversas(conversa("5511900000001", "wamid.A1"))));
    banco.lotes.push(lote("a2", "org-A", payloadDeConversas(conversa("5511900000002", "wamid.A2"))));
    banco.lotes.push(lote("b1", "org-B", payloadDeConversas(conversa("5511900000003", "wamid.B1"))));

    const r = await chamar();
    expect(r.status).toBe(200);
    expect(banco.selectsDaFila).toHaveLength(1);
    expect(banco.selectsDaFila[0]).not.toMatch(/payload/);

    const corpo = (await r.json()) as { data: { escolhidos: number; processados: number } };
    expect(corpo.data.escolhidos).toBe(2);
    expect(doLote("a1").processado_em).not.toBeNull();
    expect(doLote("b1").processado_em).not.toBeNull();
    // O segundo lote da org-A espera a próxima chamada, intocado.
    expect(doLote("a2").processado_em).toBeNull();
    expect(doLote("a2").payload).not.toEqual({});
    expect(banco.mensagens.map((m) => m.external_id).sort()).toEqual(["wamid.A1", "wamid.B1"]);
  });

  it("⭐ sem lote pendente: 200 e nenhuma auditoria", async () => {
    const r = await chamar();
    expect(r.status).toBe(200);
    expect(fora.auditar).not.toHaveBeenCalled();
  });
});

describe("cron meta-history-import · retomada e desistência", () => {
  it("⭐ retoma do `proximo` guardado em `resultado`: a conversa já feita não é relida", async () => {
    banco.lotes.push(
      lote(
        "r1",
        "org-A",
        payloadDeConversas(conversa("5511900000001", "wamid.R1"), conversa("5511900000002", "wamid.R2")),
        { resultado: { estado: "incompleto", proximo: 1 } },
      ),
    );
    await chamar();
    expect(banco.mensagens.map((m) => m.external_id)).toEqual(["wamid.R2"]);
    expect(doLote("r1").processado_em).not.toBeNull();
  });

  it("⭐ fatia sem avanço soma tentativa; na 5ª abandona com `sem_avanco` e payload vazio", async () => {
    // A leitura da conexão "demora" mais que a fatia: a rodada para antes da 1ª conversa.
    banco.atrasoDaSessao = 60_000;
    banco.lotes.push(lote("s1", "org-A", payloadDeConversas(conversa("5511900000001", "wamid.S1")), { tentativas: 3 }));

    await chamar();
    expect(doLote("s1").tentativas).toBe(4);
    expect(doLote("s1").processado_em).toBeNull();
    expect(doLote("s1").payload).not.toEqual({});
    expect(doLote("s1").trava_ate).toBeNull();

    await chamar();
    expect(doLote("s1").tentativas).toBe(5);
    expect(doLote("s1").processado_em).not.toBeNull();
    expect(doLote("s1").erro).toBe("sem_avanco");
    expect(doLote("s1").payload).toEqual({});
    expect(banco.mensagens).toHaveLength(0);
  });

  it("fatia que avançou NÃO soma tentativa e guarda de onde retomar", async () => {
    banco.lotes.push(
      lote(
        "p1",
        "org-A",
        payloadDeConversas(conversa("5511900000001", "wamid.P1"), conversa("5511900000002", "wamid.P2")),
        { tentativas: 4 },
      ),
    );
    // A 1ª conversa entra e a gravação dela "demora" além da fatia: a 2ª fica para a próxima.
    let leituras = 0;
    const original = banco.mensagens.push.bind(banco.mensagens);
    banco.mensagens.push = (...itens: Array<Record<string, unknown>>) => {
      leituras += 1;
      avanco += 60_000;
      return original(...itens);
    };
    await chamar();
    banco.mensagens.push = original;
    expect(leituras).toBe(1);
    expect(doLote("p1").tentativas).toBe(4);
    expect(doLote("p1").processado_em).toBeNull();
    expect((doLote("p1").resultado as { proximo: number }).proximo).toBe(1);
  });

  it("⭐ erro na 5ª tentativa abandona o lote com payload vazio", async () => {
    banco.titularQuebrado = true;
    banco.lotes.push(lote("e1", "org-A", payloadDeConversas(conversa("5511900000001", "wamid.E1")), { tentativas: 4 }));
    await chamar();
    expect(doLote("e1").tentativas).toBe(5);
    expect(doLote("e1").processado_em).not.toBeNull();
    expect(doLote("e1").erro).toMatch(/fn_titular_apagado_a_pedido/);
    expect(doLote("e1").payload).toEqual({});
  });

  it("erro antes da 5ª: soma tentativa e o payload fica para a próxima chamada", async () => {
    banco.titularQuebrado = true;
    banco.lotes.push(lote("e2", "org-A", payloadDeConversas(conversa("5511900000001", "wamid.E2")), { tentativas: 1 }));
    await chamar();
    expect(doLote("e2").tentativas).toBe(2);
    expect(doLote("e2").processado_em).toBeNull();
    expect(doLote("e2").payload).not.toEqual({});
  });
});

describe("cron meta-history-import · lote concluído", () => {
  it("⭐ esvazia o payload, guarda as contagens e audita a importação", async () => {
    banco.lotes.push(lote("c1", "org-A", payloadDeConversas(conversa("5511900000001", "wamid.C1"))));
    await chamar();
    const l = doLote("c1");
    expect(l.processado_em).not.toBeNull();
    expect(l.payload).toEqual({});
    expect(l.erro).toBeNull();
    expect(l.resultado).toMatchObject({ estado: "processado", tipo: "conversas", conversas: 1 });
    expect(fora.auditar).toHaveBeenCalledTimes(1);
    expect(fora.auditar.mock.calls[0]?.[0]).toMatchObject({ action: "channel.history_imported", organizationId: "org-A" });
    // A importação não passa pelo caminho ao vivo.
    expect(fora.ingestMetaInbound).not.toHaveBeenCalled();
  });
});
