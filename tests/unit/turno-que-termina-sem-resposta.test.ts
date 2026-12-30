/**
 * O TURNO QUE TERMINA SEM RESPOSTA AO CLIENTE, E O QUE A EQUIPE FICA SABENDO.
 *
 * Roda o turno REAL (`runAgentTurn`, cadeia de envio inclusive) com modelo fake e um
 * banco em memória (mesmo desenho de `turno-descarta-antes-da-primeira-bolha.test.ts`).
 * O SQL não é provado aqui; as decisões do motor são.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// A cópia do material no Storage é rede; todo o resto do preparo é o real.
vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => ({ storage: { from: () => ({ copy: async () => ({ error: null }) }) } }),
}));

import { MOTIVO_ARQUIVO_RECUSADO } from "@/lib/agent-engine/agent/motivo-arquivo-recusado";
import { buildOpeningMessage, runAgentTurn } from "@/lib/agent-engine/agent/inbound-turn";
import { sendWithLedger, type LedgerStore } from "@/lib/agent-engine/edge/crm/send-ledger";
import { ArquivoRecusadoNoEnvioError } from "@/lib/agent-engine/edge/crm/send-message";
import { createFakeRegistry } from "@/lib/agent-engine/edge/llm/providers";

const ORG = "11111111-1111-4111-8111-111111111111";
const CONTATO = "22222222-2222-4222-8222-222222222222";
const CONVERSA = "33333333-3333-4333-8333-333333333333";
const CANAL = "44444444-4444-4444-8444-444444444444";
const AGENTE = "77777777-7777-4777-8777-777777777777";
const JOB_1 = "55555555-5555-4555-8555-555555555551";
const MSG_1 = "66666666-6666-4666-8666-666666666661";
const MSG_2 = "66666666-6666-4666-8666-666666666662";

/** 15h de Brasília numa terça: dentro da janela de envio. */
const AGORA = Date.UTC(2026, 9, 6, 18, 0, 0);
const MATERIAL = "88888888-8888-4888-8888-888888888888";
const PERGUNTA = "Quanto custa o plano anual?";
const NOVA = "E tem fidelidade?";

interface Mensagem {
  id: string;
  body: string;
  em: number;
}

function banco(iniciais: Mensagem[], opts: {
    emHandoff?: boolean;
    /** Canal oficial: é onde a ferramenta de modelo aprovado existe. */
    canalOficial?: boolean;
    /** O gatilho é um áudio cuja derivação ainda está aberta; o texto é o que a leitura traz. */
    audio?: { textoNaLeitura: string | null };
  } = {}) {
  const mensagens = [...iniciais];
  const payloads: Record<string, Record<string, unknown>> = {};
  let aoTomarOLock: (() => void) | null = null;
  let falharCaso = false;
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
    ...(opts.audio
      ? { type: "audio", body: null, media_url: "https://x/audio.ogg", media_derived_text: opts.audio.textoNaLeitura }
      : {}),
  });
  const vistaDe = (job: string) => Date.parse(String(payloads[job]?.ultima_inbound_vista_em ?? ""));
  const avisos: { titulo: string; severidade: string; corpo: string; ref: unknown }[] = [];
  const casos: string[] = [];
  const notas: string[] = [];
  const marcas: unknown[][] = [];
  const query = vi.fn(async (sql: string, params: unknown[] = []) => {
    if (sql.includes("insert into agent_inbox_items")) {
      avisos.push({ severidade: String(params[2]), titulo: String(params[3]), corpo: String(params[4]), ref: params[6] });
      return { rows: [{ id: "aviso" }] };
    }
    if (sql.includes("from crm_materiais m")) {
      return {
        rows: [
          {
            id: MATERIAL,
            nome: "Catálogo",
            quando_enviar: "quando pedirem",
            legenda: "",
            mime: "application/pdf",
            storage_path: `${ORG}/99999999-9999-4999-8999-999999999999.pdf`,
            tamanho: 1000,
            ativo: true,
          },
        ],
      };
    }
    if (sql.includes("insert into agent_cases")) {
      if (falharCaso) throw new Error("banco fora");
      casos.push(String(params[3]));
      return { rows: [{ case_id: "caso-1" }] };
    }
    if (sql.includes("'agent_noted', 'system'")) {
      notas.push(String(params[2]));
      return { rows: [], rowCount: 1 };
    }
    if (sql.includes("resposta_sem_texto") && /update conversations/.test(sql)) {
      marcas.push(params);
      return { rows: [{ id: params[0] }] };
    }
    if (/select provider\b[\s\S]*from channel_sessions/.test(sql) && opts.canalOficial) {
      return { rows: [{ provider: "meta_cloud" }] };
    }
    if (sql.includes(") as handoff") && opts.emHandoff) return { rows: [{ handoff: true }] };
    if (sql.includes("created_at as quando") && opts.audio) {
      return {
        rows: [{ type: "audio", media_derived_status: "pending", quando: new Date(AGORA - 3_600_000) }],
      };
    }
    if (/select media_url, media_derived_status\s+from messages/.test(sql)) {
      return { rows: [{ media_url: "https://x/audio.ogg", media_derived_status: "pending" }] };
    }
    if (sql.includes("from meta_templates")) {
      return {
        rows: [
          {
            components: [{ type: "BODY", text: "Olá! Seguimos à disposição." }],
            parameter_format: "POSITIONAL",
            status: "APPROVED",
          },
        ],
      };
    }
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
    avisos,
    casos,
    notas,
    marcas,
    oCasoFalha: () => {
      falharCaso = true;
    },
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

type Passo = { texto: string; cortado?: boolean } | { ferramenta: string; args: Record<string, unknown> };

const enviar = (body: string): Passo => ({ ferramenta: "send_message", args: { body } });
const diz = (texto: string): Passo => ({ texto });
const cortado = (texto: string): Passo => ({ texto, cortado: true });

/** Uma resposta do modelo por item; depois delas, o checkpoint. */
function modelo(passos: Passo[]) {
  const prompts: string[] = [];
  const ferramentas: string[][] = [];
  const doGenerate = async (opts: { prompt: unknown; tools?: { name: string }[] }) => {
    prompts.push(JSON.stringify(opts.prompt));
    ferramentas.push((opts.tools ?? []).map((t) => t.name));
    const passo = passos[prompts.length - 1] ?? {
      texto: JSON.stringify({ commitments: [], objections: [], next_action: null, rolling_summary: "ok" }),
    };
    return "ferramenta" in passo
      ? {
          content: [
            {
              type: "tool-call" as const,
              toolCallId: `c${prompts.length}`,
              toolName: passo.ferramenta,
              input: JSON.stringify(passo.args),
            },
          ],
          finishReason: { unified: "tool-calls" as const, raw: undefined },
          usage: USO,
          warnings: [],
        }
      : {
          content: [{ type: "text" as const, text: passo.texto }],
          finishReason: { unified: passo.cortado ? ("length" as const) : ("stop" as const), raw: undefined },
          usage: USO,
          warnings: [],
        };
  };
  return { prompts, ferramentas, registry: createFakeRegistry(doGenerate as never) };
}

async function rodar(
  b: ReturnType<typeof banco>,
  t: {
    passos: Passo[];
    casos?: boolean;
    palavras?: string[];
    tipoDoJob?: string;
    /** O desfecho do canal por envio; sem isto, tudo sai. */
    canal?: (envio: Record<string, unknown>) => Record<string, unknown> | null | Promise<Record<string, unknown>>;
    tetoDeEnvios?: number;
    semBolhas?: boolean;
  },
) {
  b.payloads[JOB_1] = {
    inbound_message_id: MSG_1,
    ...(t.tipoDoJob === "case_reply_turn" ? { case_id: "caso-da-equipe" } : {}),
    ultima_inbound_vista_em: new Date(M1.em).toISOString(),
  };
  const enviados: Record<string, unknown>[] = [];
  const m = modelo(t.passos);
  await runAgentTurn(
    {
      log: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
      llmCfg: { openrouterApiKey: "fake" },
      crmCfg: {},
      registry: m.registry,
      knobs: {
        maxSteps: 8,
        ...(t.tetoDeEnvios ? { maxSendsPerTurn: t.tetoDeEnvios } : {}),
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
          const outro = await t.canal?.(envio);
          if (outro) return outro;
          return { kind: "sent", idempotencyKey: `k${enviados.length}`, messageId: `m${enviados.length}` };
        },
      }),
    } as never,
    {
      id: JOB_1,
      organization_id: ORG,
      contact_id: CONTATO,
      kind: t.tipoDoJob ?? "inbound_turn",
      payload: b.payloads[JOB_1],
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
          casesEnabled: t.casos === true,
          historyMessageWindow: 20,
          historyTokenWindow: 1000,
          handoffKeywords: t.palavras ?? [],
          filtroDePalavraChave: null,
          splitMessages: t.semBolhas !== true,
          splitMaxChars: 60,
          vozEnabled: false,
        },
        routerId: null,
        intentName: null,
        confidence: null,
        outcome: "fallback",
      },
      channelSessionId: CANAL,
      conversationId: CONVERSA,
      inboundMessageId: MSG_1,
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
  return { enviados, prompts: m.prompts, ferramentas: m.ferramentas };
}

const M1: Mensagem = { id: MSG_1, body: PERGUNTA, em: AGORA - 30_000 };
const M2: Mensagem = { id: MSG_2, body: NOVA, em: AGORA - 2_000 };
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], shouldAdvanceTime: true });
  vi.setSystemTime(AGORA);
});
afterEach(() => vi.useRealTimers());

const ENCERRAR: Passo = { ferramenta: "finish_without_reply", args: { reason: "acknowledgement_only" } };
const MODELO_APROVADO: Passo = {
  ferramenta: "send_template",
  args: { template_name: "retomada", language: "pt_BR", values: {} },
};

describe("turno que terminou sem resposta (casos desligados, o padrão)", () => {
  it("correção que só escreve texto solto vira aviso na Central", async () => {
    const b = banco([M1]);
    const r = await rodar(b, { passos: [diz("O plano custa..."), diz("continuo em texto solto")] });
    expect(r.enviados).toEqual([]);
    expect(b.avisos).toHaveLength(1);
    expect(b.avisos[0]).toMatchObject({
      severidade: "critical",
      titulo: "A IA terminou o atendimento sem responder ao cliente",
      ref: CONVERSA,
    });
  });

  it("silêncio DECLARADO não avisa ninguém, e a ferramenta só existe na correção", async () => {
    const b = banco([M1]);
    const r = await rodar(b, { passos: [diz("(nada a dizer)"), ENCERRAR] });
    expect(r.enviados).toEqual([]);
    expect(b.avisos).toEqual([]);
    expect(r.ferramentas[0]).not.toContain("finish_without_reply");
    expect(r.ferramentas[1]).toContain("finish_without_reply");
  });

  it("saída cortada no limite de tamanho avisa mesmo com silêncio declarado", async () => {
    const b = banco([M1]);
    await rodar(b, { passos: [cortado("O plano anual cus"), ENCERRAR] });
    expect(b.avisos.map((a) => a.titulo)).toEqual(["Resposta do agente truncada — nenhuma mensagem saiu"]);
  });

  it("controle: correção que responde não avisa", async () => {
    const b = banco([M1]);
    const r = await rodar(b, { passos: [diz("texto solto"), enviar("O plano anual dura doze meses.")] });
    expect(r.enviados.length).toBeGreaterThan(0);
    expect(b.avisos).toEqual([]);
  });
});

describe("turno que terminou sem resposta (casos ligados)", () => {
  it("truncamento abre caso, e não aviso em dobro", async () => {
    const b = banco([M1]);
    await rodar(b, { casos: true, passos: [cortado("O plano"), diz("nada")] });
    expect(b.casos).toHaveLength(1);
    expect(b.avisos).toEqual([]);
  });

  it("se o caso não abre por erro, o aviso sai do mesmo jeito", async () => {
    const b = banco([M1]);
    b.oCasoFalha();
    await rodar(b, { casos: true, passos: [cortado("O plano"), diz("nada")] });
    expect(b.casos).toEqual([]);
    expect(b.avisos).toHaveLength(1);
  });

  it("texto solto sem decisão só avisa: não abre caso", async () => {
    const b = banco([M1]);
    await rodar(b, { casos: true, passos: [diz("obrigado"), diz("obrigado")] });
    expect(b.casos).toEqual([]);
    expect(b.avisos).toHaveLength(1);
  });
});

describe("a IA promete a equipe e não passa a conversa", () => {
  const TITULO = "A IA disse ao cliente que a equipe ia assumir, mas não passou a conversa";

  it("casos desligados: a mensagem sai e a equipe é avisada", async () => {
    const b = banco([M1]);
    const r = await rodar(b, {
      passos: [enviar("Vou passar seu pedido para atendimento humano, tudo bem?"), diz("fim")],
    });
    expect(r.enviados.length).toBeGreaterThan(0);
    expect(b.avisos.map((a) => a.titulo)).toEqual([TITULO]);
  });

  it("vale para o nome que a empresa cadastrou", async () => {
    const b = banco([M1]);
    await rodar(b, {
      palavras: ["rosana"],
      passos: [enviar("Vou falar com a Rosana sobre isso."), diz("fim")],
    });
    expect(b.avisos.map((a) => a.titulo)).toEqual([TITULO]);
  });

  it.each([
    ["assunto cadastrado como palavra", ["preço"], "Vou te passar o preço do plano anual."],
    ["resposta comum", [], "O plano anual dura doze meses."],
  ])("controle: %s não avisa", async (_nome, palavras, corpo) => {
    const b = banco([M1]);
    await rodar(b, { palavras, passos: [enviar(corpo), diz("fim")] });
    expect(b.avisos).toEqual([]);
  });
});

describe("modelo aprovado (send_template) e mensagem nova do cliente", () => {
  it("controle: sem mensagem nova, o modelo aprovado sai", async () => {
    const r = await rodar(banco([M1], { canalOficial: true }), { passos: [MODELO_APROVADO, diz("fim")] });
    expect(r.enviados).toHaveLength(1);
    expect(r.enviados[0]).toHaveProperty("template");
  });

  it("mensagem nova antes do envio: o modelo aprovado não sai", async () => {
    const b = banco([M1, M2], { canalOficial: true });
    const r = await rodar(b, { passos: [MODELO_APROVADO, diz("fim")] });
    expect(r.enviados).toEqual([]);
    expect(b.payloads[JOB_1]!.motivo_do_descarte).toBe("resposta_obsoleta");
    expect(b.avisos).toEqual([]);
  });

  it("mensagem nova enquanto a cadeia roda: também não sai", async () => {
    const b = banco([M1], { canalOficial: true });
    b.chegaDuranteACadeia(M2);
    const r = await rodar(b, { passos: [MODELO_APROVADO, diz("fim")] });
    expect(r.enviados).toEqual([]);
    expect(b.payloads[JOB_1]!.motivo_do_descarte).toBe("resposta_obsoleta");
  });

  it("texto descartado não abre caminho para o modelo aprovado", async () => {
    const b = banco([M1, M2], { canalOficial: true });
    const r = await rodar(b, { passos: [enviar("O plano dura doze meses."), MODELO_APROVADO, diz("fim")] });
    expect(r.enviados).toEqual([]);
    expect(r.prompts[2]).toContain("resposta_obsoleta");
  });
});

describe("resposta da equipe que parou num portão do turno", () => {
  it("conversa com uma pessoa: o motivo fica na linha do tempo do caso", async () => {
    const b = banco([M1], { emHandoff: true });
    const r = await rodar(b, { tipoDoJob: "case_reply_turn", passos: [enviar("Aprovado!")] });
    expect(r.enviados).toEqual([]);
    expect(b.notas).toHaveLength(1);
    expect(b.notas[0]).toMatch(/^Retorno ao cliente NÃO enviado: a conversa está com uma pessoa/);
  });

  it("controle: turno comum parado no mesmo portão não escreve em caso nenhum", async () => {
    const b = banco([M1], { emHandoff: true });
    await rodar(b, { passos: [enviar("Aprovado!")] });
    expect(b.notas).toEqual([]);
  });
});

describe("áudio cuja transcrição atrasou", () => {
  it("o turno leu só [audio]: deixa a marca para responder quando o texto chegar", async () => {
    const b = banco([M1], { audio: { textoNaLeitura: null } });
    await rodar(b, { passos: [enviar("Recebi seu áudio, já te respondo."), diz("fim")] });
    expect(b.marcas).toHaveLength(1);
    expect(b.marcas[0]).toEqual(expect.arrayContaining([MSG_1, JOB_1]));
  });

  it("a transcrição ficou pronta entre a espera e a leitura: sem marca, sem resposta em dobro", async () => {
    const b = banco([M1], { audio: { textoNaLeitura: "Quanto custa o plano anual?" } });
    const r = await rodar(b, { passos: [enviar("O plano anual dura doze meses."), diz("fim")] });
    expect(r.enviados.length).toBeGreaterThan(0);
    expect(b.marcas).toEqual([]);
  });
});

type LinhaDoLedger = { id: string; seq: number; status: string; last_error: string | null; crm_message_id: string | null };

function ledgerEmMemoria() {
  const linhas: LinhaDoLedger[] = [];
  let chaves = 0;
  const daPosicao = (seq: number) => linhas.find((l) => l.seq === seq);
  const store = {
    create: async (i) => {
      if (daPosicao(i.seq)) throw Object.assign(new Error("duplicado"), { code: "23505" });
      const id = `chave-${++chaves}`;
      linhas.push({ id, seq: i.seq, status: "requested", last_error: null, crm_message_id: null });
      return id;
    },
    find: async (i) => (daPosicao(i.seq) ?? null) as Awaited<ReturnType<LedgerStore["find"]>>,
    rotate: async (i) => {
      const id = `chave-${++chaves}`;
      Object.assign(daPosicao(i.seq)!, { id, status: "requested", last_error: null, crm_message_id: null });
      return id;
    },
    message: async () => null,
    update: async (_org, key, status, id, erro) => {
      Object.assign(linhas.find((l) => l.id === key)!, { status, last_error: erro, crm_message_id: id });
    },
    setMediaPath: async (_org, _key, path) => path,
  } satisfies LedgerStore;
  return { store, linhas };
}

describe("o banco recusou o arquivo da IA", () => {
  const RECUSA = { kind: "unavailable", reason: MOTIVO_ARQUIVO_RECUSADO };
  const recusaArquivo = (e: Record<string, unknown>) => (e.media ? RECUSA : null);
  const comMaterial = (body: string): Passo => ({
    ferramenta: "send_message",
    args: { body, material_id: MATERIAL, cliente_pediu: true },
  });
  const TEXTO = "O plano anual dura doze meses.";

  it("o modelo responde em texto no mesmo turno, na mesma posição do ledger, e o job não re-tenta", async () => {
    const b = banco([M1]);
    const r = await rodar(b, { canal: recusaArquivo, passos: [comMaterial("Segue o catálogo"), enviar(TEXTO)] });
    expect(r.enviados).toHaveLength(2);
    expect(r.enviados[0]).toMatchObject({ seq: 1, materialId: MATERIAL });
    expect(r.enviados[1]).toMatchObject({ seq: 1, body: TEXTO });
    expect(r.enviados[1]).not.toHaveProperty("media");
    expect(r.prompts[1]).toContain("arquivo_nao_enviado");
    expect(b.avisos).toEqual([]);
  });

  it("a recusa não gasta o teto de mensagens do turno", async () => {
    const r = await rodar(banco([M1]), {
      canal: recusaArquivo,
      tetoDeEnvios: 1,
      passos: [comMaterial("Segue o catálogo"), enviar(TEXTO)],
    });
    expect(r.enviados.at(-1)).toMatchObject({ seq: 1, body: TEXTO });
  });

  it("só insiste no arquivo: vale o turno mudo — correção e, sem texto, aviso na Central", async () => {
    const b = banco([M1]);
    const r = await rodar(b, {
      canal: recusaArquivo,
      passos: [comMaterial("Segue o catálogo"), diz("pronto"), comMaterial("Aqui está o arquivo"), diz("pronto")],
    });
    expect(r.enviados.map((e) => e.seq)).toEqual([1, 1]);
    expect(r.ferramentas[2]).toContain("finish_without_reply");
    expect(b.avisos).toHaveLength(1);
    expect(b.avisos[0]).toMatchObject({ severidade: "critical", ref: CONVERSA });
  });

  it("texto longo já saiu antes do arquivo: o modelo ouve que o texto foi, e a repetição é barrada", async () => {
    const longo = "O plano anual tem suporte, instalação e treinamento. ".repeat(25).trim();
    const r = await rodar(banco([M1]), {
      canal: recusaArquivo,
      semBolhas: true,
      passos: [comMaterial(longo), enviar(longo), diz("ok")],
    });
    expect(r.enviados.map((e) => ("media" in e ? "arquivo" : "texto"))).toEqual(["texto", "arquivo"]);
    expect(r.prompts[1]).toContain("um arquivo NÃO pôde ser enviado");
    expect(r.prompts[2]).toContain("duplicate_suppressed");
  });

  describe("job re-tentado depois de o texto já ter sido aceito", () => {
    /** Duas rodadas do MESMO job, com o ledger real sobre linhas em memória. */
    async function duasRodadas(segunda: Passo[]) {
      const { store, linhas } = ledgerEmMemoria();
      const aoCliente: string[] = [];
      const canal = async (e: Record<string, unknown>) => {
        const intencao = { tenantId: ORG, leadId: CONTATO, jobId: String(e.jobId), seq: Number(e.seq), body: String(e.body) };
        try {
          const r = await sendWithLedger(store, intencao, async (key) => {
            if (e.media) {
              await store.update(ORG, key, "failed", null, MOTIVO_ARQUIVO_RECUSADO);
              throw new ArquivoRecusadoNoEnvioError();
            }
            aoCliente.push(String(e.body));
            return { id: key, status: "sent" };
          });
          return { ...r, messageId: "crmMessageId" in r ? r.crmMessageId : null };
        } catch (err) {
          if (err instanceof ArquivoRecusadoNoEnvioError) return RECUSA;
          throw err;
        }
      };
      const b = banco([M1]);
      // Os dois fechamentos (e a correção deles) vêm inválidos: o job cai depois do envio.
      await expect(
        rodar(b, { canal, passos: [comMaterial("Segue o catálogo"), enviar(TEXTO), diz("ok"), diz("x"), diz("x"), diz("x")] }),
      ).rejects.toThrow();
      expect(aoCliente).toEqual([TEXTO]);
      expect(linhas).toMatchObject([{ seq: 1, status: "accepted", last_error: null }]);
      await rodar(b, { canal, passos: segunda });
      return aoCliente;
    }

    it("a 2ª rodada vai direto a outro texto: o cliente recebe uma só mensagem", async () => {
      expect(await duasRodadas([enviar("São doze meses de plano."), diz("ok")])).toEqual([TEXTO]);
    });

    it("a 2ª rodada repete o arquivo: nada novo sai", async () => {
      expect(await duasRodadas([comMaterial("Segue o catálogo"), diz("ok")])).toEqual([TEXTO]);
    });
  });

  it("resposta da equipe que parou no arquivo: o motivo fica na linha do tempo do caso", async () => {
    const b = banco([M1]);
    await rodar(b, { tipoDoJob: "case_reply_turn", canal: recusaArquivo, passos: [comMaterial("Segue o catálogo"), diz("pronto")] });
    expect(b.notas).toHaveLength(1);
    expect(b.notas[0]).toMatch(/^Retorno ao cliente NÃO enviado: o arquivo não pôde ser enviado/);
  });

  it("controle: a equipe respondeu e o texto saiu depois da recusa — nenhuma nota", async () => {
    const b = banco([M1]);
    await rodar(b, { tipoDoJob: "case_reply_turn", canal: recusaArquivo, passos: [comMaterial("Segue o catálogo"), enviar(TEXTO), diz("ok")] });
    expect(b.notas).toEqual([]);
  });

  it("controle: canal fora com arquivo segue re-tentando pela fila", async () => {
    await expect(
      rodar(banco([M1]), {
        canal: () => ({ kind: "unavailable", reason: "CrmTransportError" }),
        passos: [comMaterial("Segue o catálogo"), diz("ok")],
      }),
    ).rejects.toThrow("canal indisponível no envio");
  });
});
