/**
 * O E-MAIL DE QUEDA ESPERA 30 MINUTOS; A CENTRAL, NÃO.
 *
 * ─── O defeito, medido em produção (20 e 21/12/2026) ────────────────────────
 *
 * Quedas `WORKING→SCAN_QR_CODE` da UAZAPI que voltaram SOZINHAS em 5 minutos
 * (01:05→01:10 numa conexão; 00:40→00:45 noutra) mandaram "WhatsApp
 * desconectado" e "WhatsApp voltou" de madrugada, para quem não tinha nada a
 * fazer. As quedas reais ficam fora por horas.
 *
 * ─── O que estes casos prendem ──────────────────────────────────────────────
 *
 * Pela rota do cron de verdade, com a regra de aviso de verdade, num banco em
 * memória e com o relógio controlado (uma rodada a cada 5 minutos). Só o
 * servidor de WhatsApp (o adapter) e o envio do e-mail são dublês.
 *
 *   - queda que volta em 5 min: a Central abre na hora, e-mail nenhum;
 *   - queda que dura 35 min: nenhum e-mail antes dos 30, um na rodada dos 30,
 *     nenhum depois; e a volta manda um "voltou";
 *   - queda aberta pelo EMPURRÃO do provedor (que a varredura não fecha)
 *     também recebe o e-mail quando vence;
 *   - credencial recusada: Central na hora, e-mail só depois dos 30 min.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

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

function construtor(tabela: string) {
  const filtros: Array<[string, unknown]> = [];
  let op: "select" | "update" | "insert" | "upsert" = "select";
  let carga: Linha = {};

  const casa = (l: Linha) => filtros.every(([c, v]) => l[c] === v);
  const executar = () => {
    const linhas = (tabelas[tabela] ??= []);
    if (op === "update") {
      for (const l of linhas) if (casa(l)) Object.assign(l, carga);
      return { data: null, error: null };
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
    return { data: linhas.filter(casa).map((l) => ({ ...l })), error: null };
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
    limit: async () => executar(),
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

// ─── Relógio e rodadas ──────────────────────────────────────────────────────

const T0 = Date.parse("2026-12-21T04:05:00.000Z"); // 01:05 em Brasília
const MIN = 60_000;
let minuto = 0;

const caiu: Resposta = { reachable: true, status: "SCAN_QR_CODE", detail: null };
const viva: Resposta = { reachable: true, status: "WORKING", detail: null };

/** Uma rodada do vigia no minuto atual, e o relógio anda 5 minutos. */
async function rodada(r: Resposta): Promise<void> {
  vi.setSystemTime(T0 + minuto * MIN);
  roteiro = [r];
  const { GET } = await import("@/app/api/v1/cron/channel-health/route");
  const res = await GET({ headers: new Headers({ authorization: `Bearer ${SEGREDO}` }) } as never);
  expect(res.status).toBe(200);
  expect(roteiro, "o roteiro não foi consumido").toHaveLength(0);
  minuto += 5;
}

const avisos = () => tabelas.agent_inbox_items ?? [];
const avisosAbertos = () => avisos().filter((a) => a.status !== "resolved");
const emailsDe = (tipo: string) => emails.filter((e) => e.tipo === tipo);

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  minuto = 0;
  emails.length = 0;
  roteiro = [];
  tabelas = {
    channel_sessions: [
      {
        id: "sess-1",
        organization_id: "org-1",
        status: "WORKING",
        display_name: "Giovanna",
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

afterEach(() => {
  vi.useRealTimers();
});

describe("queda que volta sozinha em 5 minutos", () => {
  it("a Central abre na hora, e nenhum e-mail sai — nem de queda, nem de volta", async () => {
    await rodada(caiu); // 01:05
    expect(avisosAbertos()).toHaveLength(1);
    expect(avisosAbertos()[0]).toMatchObject({ kind: "qr_rescan", severity: "critical" });
    expect(emails).toHaveLength(0);

    await rodada(viva); // 01:10
    expect(avisosAbertos()).toHaveLength(0);
    expect(emails).toHaveLength(0);
    // A marca da queda some com o episódio, e as outras chaves ficam.
    expect(tabelas.channel_sessions?.[0]?.metadata).toEqual({ ai_gate: "allowlist" });
  });
});

describe("queda que dura 35 minutos", () => {
  it("nenhum e-mail antes dos 30, um na rodada dos 30, nenhum depois; a volta manda um 'voltou'", async () => {
    for (let i = 0; i < 6; i++) await rodada(caiu); // 0, 5, 10, 15, 20, 25 min
    expect(emails, "e-mail saiu antes dos 30 minutos").toHaveLength(0);
    expect(avisos()).toHaveLength(1);

    await rodada(caiu); // 30 min
    expect(emailsDe("caiu")).toHaveLength(1);
    expect(emailsDe("caiu")[0]?.titulo).toMatch(/WhatsApp "Giovanna" desconectado/);

    await rodada(caiu); // 35 min
    await rodada(caiu); // 40 min
    expect(emailsDe("caiu"), "o e-mail de queda repetiu").toHaveLength(1);
    expect(avisos()).toHaveLength(1);

    await rodada(viva); // 45 min
    expect(emailsDe("voltou")).toHaveLength(1);
    expect(emailsDe("caiu")).toHaveLength(1);
    expect(avisosAbertos()).toHaveLength(0);
    expect(tabelas.channel_sessions?.[0]?.metadata).toEqual({ ai_gate: "allowlist" });
  });

  it("o relógio é o da ABERTURA do episódio, não o da rodada", async () => {
    await rodada(caiu); // abre às 01:05
    minuto = 29; // a próxima rodada cai 29 min depois da abertura
    await rodada(caiu);
    expect(emails).toHaveLength(0);
    minuto = 31;
    await rodada(caiu);
    expect(emailsDe("caiu")).toHaveLength(1);
  });

  it("trocar o rótulo da queda (QR → FAILED) não reinicia o relógio nem repete o e-mail", async () => {
    await rodada(caiu); // 0
    minuto = 20;
    await rodada({ reachable: true, status: "FAILED", detail: null }); // novo rótulo, Central avisa
    expect(avisos()).toHaveLength(2);
    expect(emails).toHaveLength(0);
    minuto = 30;
    await rodada({ reachable: true, status: "FAILED", detail: null });
    expect(emailsDe("caiu")).toHaveLength(1);
    minuto = 35;
    await rodada(caiu); // volta ao rótulo antigo: Central avisa, e-mail não repete
    expect(emailsDe("caiu")).toHaveLength(1);
  });
});

describe("queda aberta pelo EMPURRÃO do provedor", () => {
  it("a varredura lê WORKING (não fecha o episódio), e o e-mail sai quando vence", async () => {
    const { sincronizarSaudeDaConexao } = await import("@/lib/channels/health");
    const { createAdminClient } = await import("@/lib/supabase/admin");
    vi.setSystemTime(T0);
    await sincronizarSaudeDaConexao(
      createAdminClient(),
      { id: "sess-1", organization_id: "org-1", status: "FAILED" },
      { reachable: true, status: "FAILED", detail: null },
      "Giovanna",
      "empurrao",
    );
    expect(avisosAbertos()).toHaveLength(1);
    expect(emails).toHaveLength(0);

    minuto = 25;
    await rodada(viva);
    expect(emails).toHaveLength(0);
    minuto = 35;
    await rodada(viva);
    expect(emailsDe("caiu")).toHaveLength(1);
    expect(avisosAbertos()).toHaveLength(1);
  });
});

describe("os casos que a Central avisa na hora por configuração", () => {
  it("credencial recusada: Central na 1ª rodada, e-mail só depois dos 30 min", async () => {
    const { DETALHE_CREDENCIAL_RECUSADA } = await import("@/lib/channels/health");
    const recusada: Resposta = { reachable: false, status: null, detail: DETALHE_CREDENCIAL_RECUSADA };
    await rodada(recusada);
    expect(avisosAbertos()[0]).toMatchObject({ severity: "critical" });
    expect(emails).toHaveLength(0);
    for (let i = 0; i < 5; i++) await rodada(recusada); // até 25 min
    expect(emails).toHaveLength(0);
    await rodada(recusada); // 30 min
    expect(emailsDe("caiu")).toHaveLength(1);
  });
});
