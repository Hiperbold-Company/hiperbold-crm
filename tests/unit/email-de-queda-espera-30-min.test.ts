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
/** O que cada envio responde, em ordem; vazio = "enviado". */
let desfechosDoEnvio: string[] = [];
vi.mock("@/lib/channels/aviso-por-email", () => ({
  avisarConexaoPorEmail: vi.fn(async (_admin: unknown, args: { evento: { tipo: string; titulo?: string } }) => {
    emails.push(args.evento);
    return desfechosDoEnvio.shift() ?? "enviado";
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

/** `trg_channel_sessions_updated_at`: todo UPDATE troca o carimbo, com microssegundos. */
let escritas = 0;
const carimbo = () => `2026-12-21T04:05:00.${String(++escritas).padStart(6, "0")}+00:00`;

/** Roda antes de cada UPDATE; devolver uma mensagem faz a escrita falhar. */
let antesDoUpdate: ((tabela: string, carga: Linha) => string | void) | null = null;
/** Roda antes de cada leitura de UMA linha; devolver uma mensagem faz a leitura falhar. */
let antesDoSelect: ((tabela: string) => string | void) | null = null;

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
      const falha = antesDoUpdate?.(tabela, carga);
      if (falha) return { data: null, error: { message: falha } };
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
      const falha = op === "select" ? antesDoSelect?.(tabela) : undefined;
      if (falha) return { data: null, error: { message: falha } };
      const r = executar();
      return { data: (r.data as Linha[] | null)?.[0] ?? null, error: r.error };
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

const sessao = () => tabelas.channel_sessions![0]!;
const avisos = () => tabelas.agent_inbox_items ?? [];
const avisosAbertos = () => avisos().filter((a) => a.status !== "resolved");
const emailsDe = (tipo: string) => emails.filter((e) => e.tipo === tipo);

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  minuto = 0;
  antesDoUpdate = null;
  antesDoSelect = null;
  desfechosDoEnvio = [];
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
        updated_at: "2026-12-21T04:00:00.123456+00:00",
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
    await rodada({ reachable: true, status: "FAILED", detail: null }); // novo rótulo, a Central atualiza o mesmo aviso
    expect(avisos()).toHaveLength(1);
    expect(String(avisos()[0]!.title)).toContain("FAILED");
    expect(emails).toHaveLength(0);
    minuto = 30;
    await rodada({ reachable: true, status: "FAILED", detail: null });
    expect(emailsDe("caiu")).toHaveLength(1);
    minuto = 35;
    await rodada(caiu); // volta ao rótulo antigo: a Central atualiza, e-mail não repete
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
    // Canal cuja pergunta de saúde só mede a conta: `WORKING` não desmente a queda.
    sessao().provider = "zernio";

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

// ─── Auditoria de 21/12/2026 ────────────────────────────────────────────────

const marca = () => (sessao().metadata as Record<string, unknown>).aviso_queda_em_curso;
const episodio = () => tabelas.channel_session_health?.[0]?.escalated_status;

/** Abre a queda pelo empurrão do provedor, que a varredura não fecha. */
async function empurrarQueda(): Promise<void> {
  const { sincronizarSaudeDaConexao } = await import("@/lib/channels/health");
  const { createAdminClient } = await import("@/lib/supabase/admin");
  vi.setSystemTime(T0 + minuto * MIN);
  await sincronizarSaudeDaConexao(
    createAdminClient(),
    { id: "sess-1", organization_id: "org-1", status: "FAILED" },
    { reachable: true, status: "FAILED", detail: null },
    "Giovanna",
    "empurrao",
  );
}

/** Outra pessoa grava a mesma linha entre a leitura e a escrita da marca. */
function escreverPorFora(vezes: number): void {
  let n = 0;
  antesDoUpdate = (tabela, carga) => {
    if (tabela !== "channel_sessions" || !carga.metadata || n >= vezes) return;
    n++;
    const linha = sessao();
    linha.metadata = { ...(linha.metadata as Linha), ai_gate_numeros: `lista-${n}` };
    linha.updated_at = carimbo();
  };
}

describe("a marca não apaga a escrita de outra pessoa (A-2)", () => {
  it("linha mudada no meio: relê, grava a marca e mantém a restrição nova da IA", async () => {
    escreverPorFora(1);
    await rodada(caiu);
    expect(sessao().metadata).toMatchObject({ ai_gate: "allowlist", ai_gate_numeros: "lista-1" });
    expect(marca()).toMatchObject({ desde: new Date(T0).toISOString() });
  });

  it("disputa que não acaba: desiste com log, sem apagar nada e sem derrubar o aviso", async () => {
    const { logger } = await import("@/lib/logger");
    vi.mocked(logger.warn).mockClear();
    escreverPorFora(Infinity);
    await rodada(caiu);
    expect(sessao().metadata).toEqual({ ai_gate: "allowlist", ai_gate_numeros: "lista-4" });
    expect(vi.mocked(logger.warn).mock.calls.map((c) => c[0]).join()).toMatch(/marca da queda não foi gravada/);
    expect(avisosAbertos()).toHaveLength(1);
  });
});

describe("leitura WORKING desta rodada (A-3)", () => {
  it.each(["uazapi", "waha"])("%s mede o número: não manda 'desconectado' com ele no ar", async (provider) => {
    await empurrarQueda();
    sessao().provider = provider;
    minuto = 35;
    await rodada(viva);
    expect(emails).toHaveLength(0);
    // O número cai de verdade: o e-mail volta a sair.
    await rodada(caiu);
    expect(emailsDe("caiu")).toHaveLength(1);
  });
});

describe("a marca que não gravou na abertura (A-4)", () => {
  const falharMarca = () => {
    antesDoUpdate = (tabela, carga) =>
      tabela === "channel_sessions" && carga.metadata ? "canceling statement due to timeout" : undefined;
  };

  it("tenta de novo na rodada seguinte, com o início da queda, e o e-mail sai aos 30 min", async () => {
    falharMarca();
    await rodada(caiu); // 0
    expect(marca()).toBeUndefined();
    antesDoUpdate = null;
    await rodada(caiu); // 5
    expect(marca()).toMatchObject({ desde: new Date(T0).toISOString() });
    expect(episodio()).toBe("SCAN_QR_CODE");
    expect(avisos(), "a repetição não abre outro aviso").toHaveLength(1);
    for (let i = 0; i < 4; i++) await rodada(caiu); // 10 a 25
    expect(emails).toHaveLength(0);
    await rodada(caiu); // 30
    expect(emailsDe("caiu")).toHaveLength(1);
  });

  it("queda do empurrão, que a varredura lê WORKING, também repete", async () => {
    sessao().provider = "zernio";
    falharMarca();
    await empurrarQueda();
    antesDoUpdate = null;
    minuto = 5;
    await rodada(viva);
    minuto = 30;
    await rodada(viva);
    expect(emailsDe("caiu")).toHaveLength(1);
    expect(episodio()).toBe("PUSH:FAILED");
  });

  it("voltou sem a marca nunca ter gravado: nenhum 'voltou', porque ninguém soube da queda", async () => {
    falharMarca();
    await rodada(caiu);
    await rodada(viva);
    expect(emails).toHaveLength(0);
    expect(avisosAbertos()).toHaveLength(0);
  });

  it("episódio anterior à regra (sem marca e sem anotação) não ganha marca nem e-mail", async () => {
    tabelas.channel_session_health = [
      { organization_id: "org-1", channel_session_id: "sess-1", escalated_status: "SCAN_QR_CODE", updated_at: "2026-12-20T00:00:00+00:00" },
    ];
    for (let i = 0; i < 9; i++) await rodada(caiu);
    expect(marca()).toBeUndefined();
    expect(emails).toHaveLength(0);
  });
});

describe("rodadas sobrepostas mandam um e-mail só (A-5)", () => {
  async function duasRodadas(r: Resposta): Promise<void> {
    vi.setSystemTime(T0 + minuto * MIN);
    roteiro = [r, r];
    const { GET } = await import("@/app/api/v1/cron/channel-health/route");
    const chamar = () => GET({ headers: new Headers({ authorization: `Bearer ${SEGREDO}` }) } as never);
    await Promise.all([chamar(), chamar()]);
    expect(roteiro).toHaveLength(0);
  }

  it("a queda vencida e, depois, a volta", async () => {
    await rodada(caiu);
    minuto = 35;
    await duasRodadas(caiu);
    expect(emailsDe("caiu")).toHaveLength(1);
    minuto = 40;
    await duasRodadas(viva);
    expect(emailsDe("voltou")).toHaveLength(1);
  });
});

describe("o envio do e-mail falhou", () => {
  it("tenta de novo na rodada seguinte; entregue, não repete, e a volta avisa", async () => {
    desfechosDoEnvio = ["falhou"];
    await rodada(caiu);
    minuto = 30;
    await rodada(caiu);
    expect(emailsDe("caiu")).toHaveLength(1);
    expect(marca()).not.toHaveProperty("email_enviado_em");
    await rodada(caiu); // 35: sai
    await rodada(caiu); // 40
    expect(emailsDe("caiu")).toHaveLength(2);
    expect(marca()).toHaveProperty("email_enviado_em");
    await rodada(viva);
    expect(emailsDe("voltou")).toHaveLength(1);
  });

  it("falha sempre: desiste no limite, e o 'voltou' não sai porque ninguém foi avisado", async () => {
    desfechosDoEnvio = Array.from({ length: 20 }, () => "falhou");
    await rodada(caiu);
    minuto = 30;
    for (let i = 0; i < 10; i++) await rodada(caiu);
    expect(emailsDe("caiu")).toHaveLength(3);
    await rodada(viva);
    expect(emailsDe("voltou")).toHaveLength(0);
    expect(sessao().metadata).toEqual({ ai_gate: "allowlist" });
  });

  it.each(["sem_destinatario", "email_nao_configurado"])("%s não é falha de envio: não repete", async (d) => {
    desfechosDoEnvio = [d];
    await rodada(caiu);
    minuto = 30;
    await rodada(caiu);
    await rodada(caiu);
    expect(emailsDe("caiu")).toHaveLength(1);
  });
});

describe("a marca de passagem não apaga a restrição da IA", () => {
  const passagem = async (): Promise<Resposta> => {
    const { DETALHE_ESTADO_DE_PASSAGEM } = await import("@/lib/channels/health");
    return { reachable: true, status: "SCAN_QR_CODE", detail: DETALHE_ESTADO_DE_PASSAGEM };
  };

  it("leitura que falha: não grava nada", async () => {
    antesDoSelect = (tabela) => (tabela === "channel_sessions" ? "canceling statement due to timeout" : undefined);
    await rodada(await passagem());
    expect(sessao().metadata).toEqual({ ai_gate: "allowlist" });
  });

  it("linha mudada no meio: relê e mantém a escrita da outra pessoa", async () => {
    escreverPorFora(1);
    await rodada(await passagem());
    expect(sessao().metadata).toMatchObject({ ai_gate: "allowlist", ai_gate_numeros: "lista-1" });
    expect(sessao().metadata).toHaveProperty("vigia_passagem_desde");
  });
});

describe("mais conexões que uma página de leitura (A-1)", () => {
  it("a última conexão também é vigiada", async () => {
    const modelo = sessao();
    // Fora de ordem de propósito: a página é por `id`, não pela ordem do banco.
    tabelas.channel_sessions = Array.from({ length: 120 }, (_, i) => ({
      ...modelo,
      id: `sess-${String(119 - i).padStart(3, "0")}`,
    }));
    vi.setSystemTime(T0);
    roteiro = Array.from({ length: 120 }, () => caiu);
    const { GET } = await import("@/app/api/v1/cron/channel-health/route");
    const res = await GET({ headers: new Headers({ authorization: `Bearer ${SEGREDO}` }) } as never);
    const { data } = (await res.json()) as { data: { sessoes: number; verificadas: number } };
    expect(data).toMatchObject({ sessoes: 120, verificadas: 120 });
    expect(new Set(avisos().map((a) => a.ref_id)).size).toBe(120);
  });
});
