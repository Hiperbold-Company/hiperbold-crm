/**
 * O VIGIA NÃO GRITA POR UMA CONEXÃO QUE OSCILA.
 *
 * ─── O defeito, medido em produção (03/12) ──────────────────────────────────
 *
 * O servidor da UAZAPI passou a alternar as instâncias entre `connecting` e
 * `connected`. O vigia traduzia cada `connecting` como `SCAN_QR_CODE`: gravava
 * a troca na coluna `status` (`channel_session.status_changed`), abria o
 * crítico na Central e mandava "WhatsApp desconectado"; a rodada seguinte
 * mandava "WhatsApp voltou". Mais de 20 e-mails em poucas horas, 5 conexões.
 *
 * ─── O que estes casos prendem ──────────────────────────────────────────────
 *
 * Pela rota do cron de verdade, com a tradução de verdade
 * (`saudeDoEstadoUazapi`) e a regra de aviso de verdade, num banco em memória:
 * só o servidor (o adapter) e o envio do e-mail são dublês.
 *
 *   - a sequência real (connected, connecting, connected, connecting,
 *     connecting, connected): só a queda que persistiu avisa, e só a volta dela;
 *   - a 1ª leitura de passagem não mexe na coluna `status`;
 *   - `disconnected` continua avisando na 1ª leitura.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

import type * as Canais from "@/lib/channels";

const SEGREDO = "segredo-do-vigia";

vi.mock("@/lib/env", () => ({
  env: { INTERNAL_CRON_SECRET: SEGREDO, INTERNAL_SECRET: "" },
}));

const emails: Array<{ tipo: string; titulo?: string }> = [];
vi.mock("@/lib/channels/aviso-por-email", () => ({
  avisarConexaoPorEmail: vi.fn(async (_admin: unknown, args: { evento: { tipo: string; titulo?: string } }) => {
    emails.push(args.evento);
    return "enviado";
  }),
}));

vi.mock("@/lib/logger", () => ({
  logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn(), debug: vi.fn() },
}));

/** O que o servidor de WhatsApp responde em cada rodada, na ordem. */
type Resposta = { reachable: boolean; status: string | null; detail: string | null };
let roteiro: Resposta[] = [];

vi.mock("@/lib/channels", async (importOriginal) => ({
  ...(await importOriginal<typeof Canais>()),
  getAdapter: () => ({
    checkHealth: async () => {
      const r = roteiro.shift();
      if (!r) throw new Error("roteiro acabou");
      return r;
    },
  }),
  resolveSessionRef: () => "ref-da-sessao",
}));

// ─── Banco em memória, só o que o vigia e a regra de aviso usam ─────────────

type Linha = Record<string, unknown>;
let tabelas: Record<string, Linha[]> = {};

/** `trg_channel_sessions_updated_at`: todo UPDATE troca o carimbo, com microssegundos. */
let escritas = 0;
const carimbo = () => `2026-12-21T04:05:00.${String(++escritas).padStart(6, "0")}+00:00`;

function construtor(tabela: string) {
  const filtros: Array<[string, unknown]> = [];
  let op: "select" | "update" | "insert" | "upsert" = "select";
  let carga: Linha = {};

  let depoisDe: [string, string] | null = null;
  let ordem: string | null = null;

  const casa = (l: Linha) =>
    filtros.every(([c, v]) => l[c] === v) && (!depoisDe || String(l[depoisDe[0]]) > depoisDe[1]);
  const executar = () => {
    const linhas = (tabelas[tabela] ??= []);
    if (op === "update") {
      const alvo = linhas.filter(casa);
      for (const l of alvo) {
        Object.assign(l, carga, tabela === "channel_sessions" ? { updated_at: carimbo() } : {});
      }
      return { data: alvo.map((l) => ({ ...l })), error: null };
    }
    if (op === "insert") {
      // `agent_inbox_items.status` nasce `open` pelo default da coluna.
      linhas.push(tabela === "agent_inbox_items" ? { status: "open", ...carga } : { ...carga });
      return { data: null, error: null };
    }
    if (op === "upsert") {
      const existente = linhas.find(
        (l) =>
          l.organization_id === carga.organization_id &&
          l.channel_session_id === carga.channel_session_id,
      );
      if (existente) Object.assign(existente, carga);
      else linhas.push({ ...carga });
      return { data: null, error: null };
    }
    const achadas = linhas.filter(casa).map((l) => ({ ...l }));
    const coluna = ordem;
    if (coluna) achadas.sort((a, z) => (String(a[coluna]) < String(z[coluna]) ? -1 : 1));
    return { data: achadas, error: null };
  };

  const b: Record<string, unknown> = {
    select: () => b,
    eq: (c: string, v: unknown) => {
      filtros.push([c, v]);
      return b;
    },
    is: (c: string, v: unknown) => {
      filtros.push([c, v]);
      return b;
    },
    gt: (c: string, v: string) => {
      depoisDe = [c, v];
      return b;
    },
    order: (c: string) => {
      ordem = c;
      return b;
    },
    limit: async (n: number) => {
      const r = executar();
      return { ...r, data: r.data?.slice(0, n) ?? null };
    },
    maybeSingle: async () => {
      const r = executar();
      return { data: (r.data as Linha[] | null)?.[0] ?? null, error: null };
    },
    update: (p: Linha) => {
      op = "update";
      carga = p;
      return b;
    },
    insert: (p: Linha) => {
      op = "insert";
      carga = p;
      return b;
    },
    upsert: (p: Linha) => {
      op = "upsert";
      carga = p;
      return b;
    },
    then: (ok: (v: unknown) => unknown, erro?: (e: unknown) => unknown) =>
      Promise.resolve(executar()).then(ok, erro),
  };
  return b;
}

vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => ({ from: (t: string) => construtor(t) }),
}));

// ─── Roteiro ────────────────────────────────────────────────────────────────

let saudeDoEstadoUazapi: (estado: string) => Resposta;

async function rodada(): Promise<Record<string, unknown>> {
  const { GET } = await import("@/app/api/v1/cron/channel-health/route");
  const res = await GET({ headers: new Headers({ authorization: `Bearer ${SEGREDO}` }) } as never);
  const json = (await res.json()) as { data?: Record<string, unknown> };
  expect(res.status).toBe(200);
  return json.data ?? {};
}

/** Roda uma rodada por estado e devolve o `status` da coluna depois de cada uma. */
async function rodarEstados(estados: string[]): Promise<Array<unknown>> {
  roteiro = estados.map((e) => saudeDoEstadoUazapi(e));
  const statusDepois: unknown[] = [];
  for (let i = 0; i < estados.length; i++) {
    await rodada();
    statusDepois.push(sessao().status);
  }
  expect(roteiro, "o roteiro não foi consumido inteiro").toHaveLength(0);
  return statusDepois;
}

const sessao = () => tabelas.channel_sessions?.[0] ?? {};
const avisosAbertos = () => (tabelas.agent_inbox_items ?? []).filter((a) => a.status !== "resolved");
const emailsDe = (tipo: string) => emails.filter((e) => e.tipo === tipo);

beforeEach(async () => {
  ({ saudeDoEstadoUazapi } = (await import("@/lib/channels/uazapi/saude")) as never);
  emails.length = 0;
  roteiro = [];
  tabelas = {
    channel_sessions: [
      {
        id: "sess-1",
        organization_id: "org-1",
        status: "WORKING",
        display_name: "Vendas",
        phone_number: "+5535999990000",
        archived_at: null,
        pareamento_qr_estado: null,
        consecutive_health_fails: 0,
        metadata: { ai_gate: "allowlist" },
      },
    ],
    channel_session_health: [],
    agent_inbox_items: [],
  };
});

describe("a sequência medida em produção", () => {
  it("connected, connecting, connected, connecting, connecting, connected: 1 queda na Central, e-mail nenhum", async () => {
    const status = await rodarEstados(["connected", "connecting", "connected", "connecting", "connecting", "connected"]);

    // A coluna não pisca na passagem isolada nem na 1ª leitura da que persiste.
    expect(status).toEqual(["WORKING", "WORKING", "WORKING", "WORKING", "SCAN_QR_CODE", "WORKING"]);
    // O e-mail de queda espera 30 min (`ESPERA_PARA_EMAIL_DE_QUEDA_MS`); aqui o relógio
    // não anda. A espera é provada em `email-de-queda-espera-30-min.test.ts`.
    expect(emails).toHaveLength(0);
    expect(tabelas.agent_inbox_items).toHaveLength(1);
    expect(avisosAbertos()).toHaveLength(0);
  });

  it("o vaivém (connecting, connected, …) nunca avisa nem pisca a coluna", async () => {
    const status = await rodarEstados(["connecting", "connected", "connecting", "connected", "connecting", "connected"]);
    expect(new Set(status)).toEqual(new Set(["WORKING"]));
    expect(emails).toHaveLength(0);
    expect(tabelas.agent_inbox_items).toHaveLength(0);
  });

  it("queda que persiste não repete o aviso nas leituras seguintes", async () => {
    await rodarEstados(["connecting", "connecting", "connecting", "connecting", "connecting"]);
    expect(tabelas.agent_inbox_items).toHaveLength(1);
    expect(emailsDe("voltou")).toHaveLength(0);
    expect(avisosAbertos()).toHaveLength(1);
  });

  it("a marca da 1ª leitura não apaga as outras chaves do metadata e some na volta", async () => {
    const { METADATA_PASSAGEM_DESDE } = await import("@/lib/channels/health");
    await rodarEstados(["connecting"]);
    const meta = sessao().metadata as Record<string, unknown>;
    expect(meta.ai_gate).toBe("allowlist");
    expect(typeof meta[METADATA_PASSAGEM_DESDE]).toBe("string");
    await rodarEstados(["connected"]);
    expect(sessao().metadata).toEqual({ ai_gate: "allowlist" });
  });

  it("marca velha (rodadas puladas) não conta como a leitura anterior", async () => {
    const { METADATA_PASSAGEM_DESDE } = await import("@/lib/channels/health");
    (sessao().metadata as Record<string, unknown>)[METADATA_PASSAGEM_DESDE] = new Date(Date.now() - 60 * 60_000).toISOString();
    const status = await rodarEstados(["connecting"]);
    expect(status).toEqual(["WORKING"]);
    expect(emails).toHaveLength(0);
  });
});

describe("queda certa continua avisando na hora (na Central; o e-mail espera 30 min)", () => {
  it("disconnected na 1ª leitura: coluna e aviso crítico na hora, e-mail ainda não", async () => {
    const status = await rodarEstados(["disconnected"]);
    expect(status).toEqual(["SCAN_QR_CODE"]);
    expect(emails).toHaveLength(0);
    expect(avisosAbertos()[0]).toMatchObject({ kind: "qr_rescan", severity: "critical" });
  });

  it("hibernated na 1ª leitura: aviso na hora", async () => {
    await rodarEstados(["hibernated"]);
    expect(avisosAbertos()).toHaveLength(1);
  });

  it("connecting depois de disconnected (já fora do ar) segue o caminho de sempre, sem 2º aviso", async () => {
    await rodarEstados(["disconnected", "connecting", "connected"]);
    expect(tabelas.agent_inbox_items).toHaveLength(1);
    expect(avisosAbertos()).toHaveLength(0);
    // Queda de 10 min: nem e-mail de queda, nem de volta.
    expect(emails).toHaveLength(0);
  });
});
