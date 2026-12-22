/**
 * O CLIENTE ESCREVE ENQUANTO OS GUARDRAILS RODAM.
 *
 * O turno já conferia se chegou mensagem nova ANTES da cadeia de guardrails. A
 * cadeia leva segundos (classificadores, pausa humana, fila do número), e quem
 * escrevia nesse intervalo recebia a resposta à pergunta anterior.
 *
 * Roda o turno REAL (`runAgentTurn`, cadeia `runBeforeSend` inclusive) com modelo
 * fake e um banco em memória; a mensagem nova entra quando a cadeia toma o lock do
 * número. Mede:
 *   1. nada sai em bolhas, em voz nem com opções, e o job não re-tenta;
 *   2. depois da 1ª bolha a resposta não é cortada;
 *   3. o turno seguinte manda responder TAMBÉM a mensagem que ficou sem resposta.
 *
 * O SQL da régua e da lista de mensagens NÃO é provado aqui (o banco é fingido):
 * isso é de `tests/invariants/turno-seguinte-responde-o-descartado.test.ts`.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Só a credencial da voz é fingida: o envio em voz é o do turno.
vi.mock("@/lib/agent-engine/agent/voz-do-turno", async (original) => ({
  ...(await original<Record<string, unknown>>()),
  resolverVozDoTurno: vi.fn(async () => ({
    apiKey: "k",
    voiceId: "v",
    modelId: "m",
    formato: "mp3",
  })),
}));

import { buildOpeningMessage, runAgentTurn } from "@/lib/agent-engine/agent/inbound-turn";
import { createFakeRegistry } from "@/lib/agent-engine/edge/llm/providers";

const ORG = "11111111-1111-4111-8111-111111111111";
const CONTATO = "22222222-2222-4222-8222-222222222222";
const CONVERSA = "33333333-3333-4333-8333-333333333333";
const CANAL = "44444444-4444-4444-8444-444444444444";
const AGENTE = "77777777-7777-4777-8777-777777777777";
const JOB_1 = "55555555-5555-4555-8555-555555555551";
const JOB_2 = "55555555-5555-4555-8555-555555555552";
const MSG_1 = "66666666-6666-4666-8666-666666666661";
const MSG_2 = "66666666-6666-4666-8666-666666666662";

/** 15h de Brasília numa terça: dentro da janela de envio. */
const AGORA = Date.UTC(2026, 9, 6, 18, 0, 0);
const PERGUNTA = "Quanto custa o plano anual?";
const NOVA = "E tem fidelidade?";
const RESPOSTA =
  "O plano anual pode ser contratado agora mesmo.\n\nPosso te explicar como funciona o começo?";

interface Mensagem {
  id: string;
  body: string;
  em: number;
}

function banco(iniciais: Mensagem[], opts: { listaFalha?: boolean } = {}) {
  const mensagens = [...iniciais];
  const payloads: Record<string, Record<string, unknown>> = {};
  let aoTomarOLock: (() => void) | null = null;
  const linha = (m: Mensagem) => ({
    id: m.id,
    direction: "inbound",
    type: "text",
    body: m.body,
    media_url: null,
    media_storage_path: null,
    media_mime: null,
    media_derived_text: null,
    sent_at: new Date(m.em),
    metadata: {},
  });
  const vistaDe = (job: string) => Date.parse(String(payloads[job]?.ultima_inbound_vista_em ?? ""));
  const query = vi.fn(async (sql: string, params: unknown[] = []) => {
    if (sql.includes("pg_advisory_xact_lock") && aoTomarOLock !== null) {
      const chegar = aoTomarOLock;
      aoTomarOLock = null;
      chegar();
    }
    // A régua: há inbound depois do que ESTE job viu?
    if (sql.includes("as obsoleta")) {
      const vista = vistaDe(params[2] as string);
      return { rows: [{ obsoleta: mensagens.some((m) => m.em > vista) }] };
    }
    if (sql.includes("motivo_do_descarte") && /update job_queue/.test(sql)) {
      payloads[params[1] as string]!.motivo_do_descarte = params[2];
      return { rows: [] };
    }
    // A lista: depois da do job até a marca, e antes dela desde o 1º descartado.
    if (sql.includes("as antes")) {
      if (opts.listaFalha) throw new Error("conexão caiu");
      const doJob = mensagens.find((m) => m.id === params[2])!;
      const vista = vistaDe(params[3] as string);
      const descartadas = Object.values(payloads)
        .filter((p) => p.motivo_do_descarte === params[5])
        .map((p) => mensagens.find((m) => m.id === p.inbound_message_id)!.em);
      const desde = descartadas.length > 0 ? Math.min(...descartadas) : Number.POSITIVE_INFINITY;
      return {
        rows: mensagens
          .filter((m) => m.id !== doJob.id)
          .filter((m) => (m.em >= doJob.em ? m.em <= vista : m.em >= desde))
          .map((m) => ({ ...linha(m), antes: m.em < doJob.em })),
      };
    }
    if (/from contacts where organization_id = \$1 and id = \$2/.test(sql)) {
      return {
        rows: [
          {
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
          },
        ],
      };
    }
    if (sql.includes("from messages") && /and id = \$3/.test(sql)) {
      const m = mensagens.find((x) => x.id === params[2]);
      return { rows: m ? [linha(m)] : [] };
    }
    if (sql.includes("from messages") && sql.includes("media_mime")) {
      return { rows: mensagens.map(linha).reverse() };
    }
    // A configuração de LLM da organização (o provedor é fake).
    if (sql.includes("ai_budgets")) return { rows: [{ llm: {}, status: "active" }] };
    if (sql.includes("playbook_pointers")) {
      return { rows: [{ layer: "platform", version_id: "v1", content: "plataforma" }] };
    }
    if (sql.includes("published_version_id,operation_revision")) {
      return {
        rows: [
          {
            published_version_id: "v1",
            operation_revision: "1",
            operation_mode: "automatic",
            paused_at: null,
            archived_at: null,
          },
        ],
      };
    }
    return { rows: [], rowCount: 0 };
  });
  return {
    pool: { query, connect: async () => ({ query, release: vi.fn() }) },
    payloads,
    /** A mensagem entra quando a cadeia já está rodando. */
    chegaDuranteACadeia: (m: Mensagem) => {
      aoTomarOLock = () => mensagens.push(m);
    },
    chega: (m: Mensagem) => mensagens.push(m),
  };
}

const USO = {
  inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 },
  outputTokens: { total: 1, text: 1, reasoning: 0 },
};

/** Um `send_message` por item de `envios`; depois, o checkpoint. */
function modelo(envios: Record<string, unknown>[]) {
  const prompts: string[] = [];
  const doGenerate = async (opts: { prompt: unknown }) => {
    prompts.push(JSON.stringify(opts.prompt));
    const envio = envios[prompts.length - 1];
    if (envio !== undefined) {
      return {
        content: [
          {
            type: "tool-call" as const,
            toolCallId: `c${prompts.length}`,
            toolName: "send_message",
            input: JSON.stringify(envio),
          },
        ],
        finishReason: { unified: "tool-calls" as const, raw: undefined },
        usage: USO,
        warnings: [],
      };
    }
    return {
      content: [
        {
          type: "text" as const,
          text: JSON.stringify({
            commitments: [],
            objections: [],
            next_action: null,
            rolling_summary: "ok",
          }),
        },
      ],
      finishReason: { unified: "stop" as const, raw: undefined },
      usage: USO,
      warnings: [],
    };
  };
  return { prompts, registry: createFakeRegistry(doGenerate as never) };
}

async function rodar(
  b: ReturnType<typeof banco>,
  t: {
    job: string;
    mensagem: string;
    vistaEm: number;
    argumentos?: Record<string, unknown>;
    segundoEnvio?: Record<string, unknown>;
    voz?: boolean;
    aoEnviar?: () => void;
  },
) {
  b.payloads[t.job] = {
    inbound_message_id: t.mensagem,
    ultima_inbound_vista_em: new Date(t.vistaEm).toISOString(),
  };
  const enviados: Record<string, unknown>[] = [];
  const m = modelo([
    t.argumentos ?? { body: RESPOSTA },
    ...(t.segundoEnvio ? [t.segundoEnvio] : []),
  ]);
  await runAgentTurn(
    {
      log: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
      llmCfg: { openrouterApiKey: "fake" },
      crmCfg: {},
      registry: m.registry,
      knobs: {
        maxSteps: 8,
        historyLimit: 10,
        maxContextTokens: 1000,
        notesIndexMaxTokens: 500,
        queuedRetryDelayMs: 1000,
        respostaObsoletaTetoMs: 120_000,
        breaker: {
          exactFailureWarn: 2,
          exactFailureBlock: 5,
          sameToolFailureWarn: 3,
          sameToolFailureHalt: 8,
          noProgressWarn: 3,
          noProgressBlock: 5,
        },
      },
      clock: () => new Date(AGORA),
      sleep: async () => {},
      channel: () => ({
        send: async (envio: Record<string, unknown>) => {
          enviados.push(envio);
          t.aoEnviar?.();
          return { kind: "sent", idempotencyKey: `k${enviados.length}`, messageId: `m${enviados.length}` };
        },
      }),
    } as never,
    {
      id: t.job,
      organization_id: ORG,
      contact_id: CONTATO,
      kind: "inbound_turn",
      payload: b.payloads[t.job],
      attempts: 1,
      claimed_by: "w",
      claimed_at: new Date(AGORA),
    } as never,
    b.pool as never,
    { workerId: "w" },
    {
      resolvedAgent: {
        config: {
          agentId: AGENTE,
          versionId: "v1",
          operationMode: "automatic",
          operationRevision: "1",
          pausedAt: null,
          systemPrompt: "persona",
          model: "claude-sonnet-4-6",
          provider: "anthropic",
          credentialId: null,
          toolIds: [],
          pipelineIds: [],
          knowledgeSourceIds: [],
          casesEnabled: false,
          historyMessageWindow: 20,
          historyTokenWindow: 1000,
          handoffKeywords: [],
          filtroDePalavraChave: null,
          splitMessages: true,
          splitMaxChars: 60,
          vozEnabled: t.voz === true,
          vozQuando: "sempre",
        },
        routerId: null,
        intentName: null,
        confidence: null,
        outcome: "fallback",
      },
      channelSessionId: CANAL,
      conversationId: CONVERSA,
      inboundMessageId: t.mensagem,
      // A abertura de produção, com o que o turno entrega a ela.
      buildOpening: (r: Parameters<Parameters<typeof runAgentTurn>[4]["buildOpening"]>[0]) =>
        buildOpeningMessage(
          r.previous,
          r.leadState,
          r.context,
          r.notesIndexBlock,
          r.projeta,
          r.entregues,
          r.compromissosBlock,
          r.currentInboundText,
          r.currentInboundSender,
          r.origemBlock,
          r.outrasMensagens,
        ),
    } as never,
  );
  return { enviados, prompts: m.prompts };
}

const M1: Mensagem = { id: MSG_1, body: PERGUNTA, em: AGORA - 30_000 };
const M2: Mensagem = { id: MSG_2, body: NOVA, em: AGORA - 2_000 };
const turno1 = { job: JOB_1, mensagem: MSG_1, vistaEm: M1.em };

const COM_OPCOES = {
  body: "Qual formato você prefere?",
  opcoes: { formato: "botoes", itens: [{ titulo: "Mensal" }, { titulo: "Anual" }] },
};

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], shouldAdvanceTime: true });
  vi.setSystemTime(AGORA);
});
afterEach(() => vi.useRealTimers());

describe("mensagem que chega durante os guardrails", () => {
  it.each([
    ["em bolhas", {}],
    ["em voz", { voz: true, argumentos: { body: "Oi! Posso te explicar como funciona." } }],
    ["com opções", { argumentos: COM_OPCOES }],
  ])("%s: nada sai, e o turno termina sem re-tentar", async (_nome, extra) => {
    // Controle: o mesmo turno, sem mensagem nova, envia.
    const calmo = await rodar(banco([M1]), { ...turno1, ...extra });
    expect(calmo.enviados.length).toBeGreaterThan(0);
    if ("voz" in extra) expect(calmo.enviados[0]).toHaveProperty("voz");
    if ("argumentos" in extra && "opcoes" in extra.argumentos)
      expect(calmo.enviados[0]).toHaveProperty("interactive");

    const b = banco([M1]);
    b.chegaDuranteACadeia(M2);
    // Resolver sem lançar É a prova de que o job não volta para a fila.
    const r = await rodar(b, { ...turno1, ...extra });
    expect(r.enviados).toEqual([]);
    expect(b.payloads[JOB_1]!.motivo_do_descarte).toBe("resposta_obsoleta");
    // O modelo ouviu o motivo, e não "canal indisponível".
    expect(r.prompts[1]).toContain("resposta_obsoleta");
  });

  it("depois da 1ª bolha a resposta não é cortada a meio", async () => {
    const b = banco([M1]);
    let chegou = false;
    const complemento = "O contrato é digital e você assina pelo celular.";
    const r = await rodar(b, {
      ...turno1,
      segundoEnvio: { body: complemento },
      aoEnviar: () => {
        if (!chegou) b.chega(M2);
        chegou = true;
      },
    });
    // As bolhas da 1ª mensagem e também a 2ª mensagem do mesmo turno.
    expect(r.enviados.length).toBeGreaterThan(2);
    expect(r.enviados.at(-1)).toMatchObject({ body: complemento });
    expect(b.payloads[JOB_1]!.motivo_do_descarte).toBeUndefined();
  });
});

describe("o turno seguinte responde a tudo", () => {
  it("a mensagem do turno descartado volta em destaque, junto da nova", async () => {
    const b = banco([M1]);
    b.chegaDuranteACadeia(M2);
    await rodar(b, turno1);

    const r = await rodar(b, { job: JOB_2, mensagem: MSG_2, vistaEm: M2.em });
    expect(r.enviados.length).toBeGreaterThan(0);
    const abertura = JSON.stringify(JSON.parse(r.prompts[0]!)).replace(/\\+"/g, '"');
    expect(abertura).toContain("Responda a TODAS agora");
    expect(abertura).toContain(`[{"texto":"${PERGUNTA}"},{"texto":"${NOVA}"}]`);
  });

  it("descartado antes da cadeia, o motivo também fica no job", async () => {
    const b = banco([M1, M2]);
    const r = await rodar(b, turno1);
    expect(r.enviados).toEqual([]);
    expect(b.payloads[JOB_1]!.motivo_do_descarte).toBe("resposta_obsoleta");
  });

  it("falha ao ler as outras mensagens não cala o turno", async () => {
    const r = await rodar(banco([M1], { listaFalha: true }), turno1);
    expect(r.enviados.length).toBeGreaterThan(0);
  });

  it("'oi' e a pergunta vistos pelo mesmo turno: a abertura manda responder às duas", async () => {
    const oi: Mensagem = { id: MSG_1, body: "oi", em: AGORA - 30_000 };
    const pergunta: Mensagem = { id: MSG_2, body: PERGUNTA, em: AGORA - 20_000 };
    const r = await rodar(banco([oi, pergunta]), {
      job: JOB_1,
      mensagem: MSG_1,
      vistaEm: pergunta.em,
    });
    const abertura = r.prompts[0]!.replace(/\\+"/g, '"');
    expect(abertura).toContain(`[{"texto":"oi"},{"texto":"${PERGUNTA}"}]`);
    expect(abertura).not.toContain("Responda a ESTA mensagem agora");
  });
});
