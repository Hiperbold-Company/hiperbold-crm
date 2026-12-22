/**
 * ÁUDIO PASSA A CONVERSA PARA A EQUIPE (oficial #6498) — no turno de verdade.
 *
 * Harness: o de `intervalo-entre-respostas-no-turno.test.ts`. O turno segue o
 * caminho de produção e para na primeira chamada de modelo (`/config LLM/`),
 * que é a prova de que a IA IA responder. A passagem é a de produção
 * (`performHumanHandoff`), medida pelo SQL que ela manda ao banco fingido.
 * Só a guarda de fronteira do job é dublada: ela confere a posse do job na
 * `job_queue`, que o banco fingido não tem.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/agent-engine/agent/destino-da-intencao", () => ({
  aplicaDestinoDaIntencao: vi.fn().mockResolvedValue({ status: "movido" }),
  funisDeProdutoDoRoteador: vi.fn().mockResolvedValue([]),
}));
const rascunho = vi.hoisted(() => ({ generateReplyDraft: vi.fn(async () => undefined) }));
vi.mock("@/lib/agent-engine/agent/reply-drafts", () => rascunho);
vi.mock("@/lib/atendimento/fronteira-server", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  guardServiceEffect: vi.fn(),
}));

import { runAgentTurn } from "@/lib/agent-engine/agent/inbound-turn";

const ORG = "11111111-1111-4111-8111-111111111111";
const CONTATO = "22222222-2222-4222-8222-222222222222";
const CONVERSA = "33333333-3333-4333-8333-333333333333";
const CANAL = "44444444-4444-4444-8444-444444444444";
const JOB = "55555555-5555-4555-8555-555555555555";
const MENSAGEM = "66666666-6666-4666-8666-666666666666";

/** Terça 15h BRT — dentro da janela anti-ban. */
const AGORA = new Date("2026-10-06T18:00:00Z");
const CHEGOU = new Date(AGORA.getTime() - 2_000);

const AGENTE = {
  agentId: "agente-1",
  versionId: "v1",
  operationMode: "automatic",
  pausedAt: null,
  systemPrompt: "persona",
  toolIds: [],
  casesEnabled: false,
  historyMessageWindow: 20,
  historyTokenWindow: 1000,
  handoffKeywords: [],
  filtroDePalavraChave: null,
  janelaDeAtendimento: null,
  replyMinIntervalMs: null,
};

const TEXTO = {
  direction: "inbound",
  type: "text",
  body: "e o prazo de entrega?",
  media_url: null,
  media_storage_path: null,
  media_mime: null,
  media_derived_text: null,
  sent_at: CHEGOU,
};

const AUDIO = {
  ...TEXTO,
  type: "audio",
  body: null,
  media_url: "https://exemplo.invalid/a.ogg",
  media_storage_path: `${ORG}/${CONVERSA}/a.ogg`,
  media_mime: "audio/ogg",
  media_derived_text: "oi, queria saber do prazo de entrega",
};

const LINHA_DO_CONTATO = {
  name: "Cliente",
  display_name: null,
  email: null,
  phone_number: "5511999999999",
  tags: [],
  is_blocked: false,
  is_personal: false,
  source: "whatsapp",
  consent: null,
  is_anonymized: false,
};

const JOB_DO_TURNO = {
  id: JOB,
  organization_id: ORG,
  contact_id: CONTATO,
  kind: "inbound_turn",
  payload: { inbound_message_id: MENSAGEM },
  attempts: 1,
  locked_by: "w",
  claim_acquired_at: AGORA.toISOString(),
  created_at: new Date(AGORA.getTime() - 60_000),
};

interface Consulta {
  sql: string;
  params: unknown[];
}

interface Estado {
  /** A mensagem do job (texto ou áudio). */
  mensagem: typeof TEXTO | typeof AUDIO;
  /** `media_derived_status` do áudio para a espera da mídia; `null` = pronto. */
  derivacao?: "pending" | null;
  /** Instante da última passagem desta conversa, se houver. */
  passagemEm?: Date | null;
  /** `conversations.metadata` (marca da devolução ao automático). */
  metadata?: Record<string, unknown> | null;
  /** O contato está em handoff (`force_human` ou silêncio vigente). */
  emHandoff?: boolean;
}

const ehDetectorDeAudio = (sql: string) => sql.includes("as audio_em");
const ehForceHuman = (sql: string) => /update contacts set force_human = true/.test(sql);
const ehAvisoDaCentral = (sql: string) => /insert into agent_inbox_items/.test(sql);
const ehPassagem = (sql: string) => /insert into passagens_de_atendimento/.test(sql);
const ehEnvio = (sql: string) => /insert into messages/i.test(sql);

/**
 * Banco fingido COM ESTADO: a passagem que um turno grava é vista pelo turno
 * seguinte — é o que permite medir "não duplica" atravessando dois turnos.
 */
function bancoFingido(estado: Estado) {
  const consultas: Consulta[] = [];
  const pool = {
    query: vi.fn(async (sql: string, params?: unknown[]) => {
      consultas.push({ sql, params: params ?? [] });
      if (ehForceHuman(sql)) estado.emHandoff = true;
      if (ehPassagem(sql)) estado.passagemEm = new Date(AGORA.getTime() - 1_000);
      if (/\) as handoff/.test(sql)) return { rows: [{ handoff: estado.emHandoff === true }] };
      if (ehDetectorDeAudio(sql)) {
        return {
          rows: [
            {
              audio_em: estado.mensagem.type === "audio" ? CHEGOU.toISOString() : null,
              saida_em: null,
              passagem_em: estado.passagemEm ? estado.passagemEm.toISOString() : null,
              metadata: estado.metadata ?? {},
              turno_em: CHEGOU.toISOString(),
            },
          ],
        };
      }
      // A espera da mídia (`midiaDerivavelPendente`): áudio com derivação aberta
      // e mais velho que o teto, para a espera sair já na primeira consulta.
      if (sql.includes("type = any($3::text[])") && sql.includes("media_url is not null")) {
        if (estado.mensagem.type !== "audio" || estado.derivacao !== "pending") return { rows: [] };
        return {
          rows: [{ type: "audio", media_derived_status: "pending", quando: new Date(AGORA.getTime() - 3_600_000) }],
        };
      }
      if (/from contacts where organization_id = \$1 and id = \$2/.test(sql)) {
        return { rows: [LINHA_DO_CONTATO] };
      }
      if (sql.includes("from messages") && /and id = \$3/.test(sql)) return { rows: [estado.mensagem] };
      if (sql.includes("from messages") && sql.includes("media_mime")) return { rows: [estado.mensagem] };
      if (sql.includes("playbook_pointers")) {
        return { rows: [{ layer: "platform", version_id: "v1", content: "plataforma" }] };
      }
      return { rows: [] };
    }),
  };
  return { pool, consultas };
}

async function turno(
  banco: ReturnType<typeof bancoFingido>,
  pausarEmAudio: boolean | undefined,
  extra: Partial<typeof AGENTE> | { operationMode: string } = {},
): Promise<Error | null> {
  try {
    await runAgentTurn(
      {
        log: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
        llmCfg: {},
        crmCfg: {},
        knobs: { maxSteps: 1 },
        clock: () => AGORA,
        sleep: async () => {},
      } as never,
      JOB_DO_TURNO as never,
      banco.pool as never,
      { workerId: "w" },
      {
        resolvedAgent: {
          config: { ...AGENTE, ...extra, ...(pausarEmAudio === undefined ? {} : { pausarEmAudio }) },
          routerId: null,
          intentName: null,
          confidence: null,
          outcome: "default",
        },
        channelSessionId: CANAL,
        conversationId: CONVERSA,
        inboundMessageId: MENSAGEM,
        buildOpening: () => "",
      } as never,
    );
    return null;
  } catch (err) {
    return err as Error;
  }
}

const contar = (b: ReturnType<typeof bancoFingido>, f: (sql: string) => boolean) =>
  b.consultas.filter((c) => f(c.sql)).length;

beforeEach(() => vi.clearAllMocks());

describe("áudio + opção ligada: a IA não responde e a conversa vai para a equipe", () => {
  it("não chega ao modelo, não envia nada, passa a conversa e abre UM aviso na Central", async () => {
    const banco = bancoFingido({ mensagem: AUDIO });

    const erro = await turno(banco, true);

    // `null` = o turno terminou sem chamar o modelo (que lançaria `config LLM`).
    expect(erro).toBeNull();
    expect(contar(banco, ehEnvio), "a IA mandou mensagem ao cliente").toBe(0);
    expect(contar(banco, ehForceHuman)).toBe(1);
    expect(contar(banco, ehPassagem)).toBe(1);
    expect(contar(banco, ehAvisoDaCentral)).toBe(1);

    const aviso = banco.consultas.find((c) => ehAvisoDaCentral(c.sql));
    // Reusa o aviso de passagem que já existe (kind com CHECK no banco).
    expect(aviso?.sql).toContain("'handoff'");
    expect(aviso?.params[1]).toBe("Cliente mandou áudio — ouvir e responder");
    expect(String(aviso?.params[2])).toContain("O cliente NÃO foi avisado");

    // O detector filtra organização E conversa (pool de serviço, sem RLS) e
    // ancora o turno na mensagem que o disparou.
    const detector = banco.consultas.find((c) => ehDetectorDeAudio(c.sql));
    expect(detector?.params).toEqual([ORG, CONVERSA, MENSAGEM]);

    // A passagem diz o porquê a quem assume.
    const passagem = banco.consultas.find((c) => ehPassagem(c.sql));
    expect(passagem?.params).toContain("Cliente mandou áudio");
    expect(passagem?.params).toContain("verificacao_manual");
  });

  it("transcrição em andamento: um aviso só, mesmo com o segundo turno do mesmo áudio", async () => {
    const estado: Estado = { mensagem: AUDIO, derivacao: "pending" };
    const banco = bancoFingido(estado);

    // 1º turno: a derivação está aberta (a espera bate no teto) e a passagem sai.
    expect(await turno(banco, true)).toBeNull();
    // 2º turno do MESMO áudio, quando a transcrição termina.
    estado.derivacao = null;
    await turno(banco, true);

    expect(contar(banco, ehAvisoDaCentral)).toBe(1);
    expect(contar(banco, ehPassagem)).toBe(1);
    expect(contar(banco, ehEnvio)).toBe(0);
  });

  it("áudio da passagem já feita não passa de novo depois de devolvida ao automático", async () => {
    // Devolver ao automático limpa `force_human`; a passagem do áudio continua lá.
    const banco = bancoFingido({
      mensagem: AUDIO,
      passagemEm: new Date(CHEGOU.getTime() + 500),
      emHandoff: false,
    });

    const erro = await turno(banco, true);

    expect(String(erro?.message)).toMatch(/config LLM/);
    expect(contar(banco, ehForceHuman)).toBe(0);
    expect(contar(banco, ehAvisoDaCentral)).toBe(0);
  });
});

describe("CONTROLES — o comportamento de hoje", () => {
  it.each([undefined, false])("áudio + opção %s: a IA responde, sem passagem nem consulta extra", async (opcao) => {
    const banco = bancoFingido({ mensagem: AUDIO });

    const erro = await turno(banco, opcao);

    expect(String(erro?.message)).toMatch(/config LLM/);
    expect(contar(banco, ehDetectorDeAudio)).toBe(0);
    expect(contar(banco, ehForceHuman)).toBe(0);
    expect(contar(banco, ehAvisoDaCentral)).toBe(0);
  });

  it("texto + opção ligada: a IA responde, sem passagem", async () => {
    const banco = bancoFingido({ mensagem: TEXTO });

    const erro = await turno(banco, true);

    expect(String(erro?.message)).toMatch(/config LLM/);
    expect(contar(banco, ehForceHuman)).toBe(0);
    expect(contar(banco, ehAvisoDaCentral)).toBe(0);
  });
});

describe("modo assistido: o áudio vai para a equipe antes de virar rascunho", () => {
  it("áudio + opção ligada: passa a conversa e não escreve rascunho", async () => {
    const banco = bancoFingido({ mensagem: AUDIO });

    const erro = await turno(banco, true, { operationMode: "assisted" });

    expect(erro).toBeNull();
    expect(rascunho.generateReplyDraft).not.toHaveBeenCalled();
    expect(contar(banco, ehEnvio)).toBe(0);
    expect(contar(banco, ehForceHuman)).toBe(1);
    expect(contar(banco, ehPassagem)).toBe(1);
    expect(contar(banco, ehAvisoDaCentral)).toBe(1);
  });

  it("CONTROLE: assistido com opção desligada segue para o rascunho, sem passagem", async () => {
    const banco = bancoFingido({ mensagem: AUDIO });

    const erro = await turno(banco, false, { operationMode: "assisted" });

    expect(erro).toBeNull();
    expect(rascunho.generateReplyDraft).toHaveBeenCalledTimes(1);
    expect(contar(banco, ehDetectorDeAudio)).toBe(0);
    expect(contar(banco, ehForceHuman)).toBe(0);
  });

  it("CONTROLE: assistido pausado não passa a conversa por áudio", async () => {
    const banco = bancoFingido({ mensagem: AUDIO });

    await turno(banco, true, { operationMode: "assisted", pausedAt: "2026-10-06T00:00:00Z" } as never);

    expect(contar(banco, ehDetectorDeAudio)).toBe(0);
    expect(contar(banco, ehForceHuman)).toBe(0);
  });
});
