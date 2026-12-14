import { beforeEach, describe, expect, it, vi } from "vitest";

import type * as ModuloDeTranscricao from "@/lib/messaging/media/transcription";

/**
 * Visão e transcrição do worker de mídia saíam pagas e não deixavam linha em
 * `llm_calls` — a tabela que a tela de uso, Execuções e o teto de orçamento
 * leem. O que estes casos fixam: chamada que SAIU grava uma linha no ponto
 * certo, com a organização da linha do evento; chamada RECUSADA antes de sair
 * (destino interno, chave da instalação) não grava nada, porque não custou.
 *
 * Mesmo dublê de `midia-base-url-do-binding.test.ts`, mais a captura do insert
 * em `llm_calls`.
 */

const downloadMock = vi.fn();
const llmCallsInsertMock = vi.fn();
const factoryMock = vi.fn(() => "modelo-de-mentira");
const transcribeDoSvcMock = vi.fn(async () => "transcrição de mentira");
const transcribeMedindoDoSvcMock = vi.fn(async () => ({
  texto: "transcrição de mentira", uso: null, custoCents: 0.0508,
}));
const atualizacoesDaMensagem = vi.fn();

const dns = vi.hoisted(() => ({ resposta: [] as Array<{ address: string; family: number }> }));
vi.mock("node:dns/promises", () => {
  const lookup = vi.fn(async () => dns.resposta);
  return { lookup, default: { lookup } };
});

const BINDING = {
  provider: "anthropic",
  model_id: "claude-haiku-4-5",
  credential_id: "cred-1",
  base_url: null as string | null,
};
let bindingDaVez: typeof BINDING | null = BINDING;
/** `organizations.settings` da empresa: o interruptor "Transcrever áudios" mora aqui. */
let settingsDaOrg: Record<string, unknown> = {};

let linhaDaMensagem = {
  id: "msg1",
  organization_id: "org1",
  type: "image" as string,
  media_mime: "image/jpeg",
  media_storage_path: "org1/conv1/msg1.jpg",
  media_derived_status: null as string | null,
};

vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => ({
    from: (tabela: string) => {
      const linha =
        tabela === "ai_purpose_bindings"
          ? bindingDaVez
          : tabela === "agent_inbox_items"
            ? null
            : tabela === "organizations"
              ? { settings: settingsDaOrg }
              : linhaDaMensagem;
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const terminais: any = {
        maybeSingle: async () => ({ data: linha, error: null }),
        insert: async (row: Record<string, unknown>) => {
          if (tabela === "llm_calls") llmCallsInsertMock(row);
          return { error: null };
        },
        update: (patch: Record<string, unknown>) => {
          if (tabela === "messages") atualizacoesDaMensagem(patch);
          return credencial.limiteConhecido
            ? { eq: () => ({ eq: () => ({ filter: async () => {
                if (credencial.rejeitaUpdate) throw new Error("rejeição sintética de UPDATE");
                return { error: credencial.falhaUpdate ? { message: "falha sintética de UPDATE" } : null };
              } }) }) }
            : { eq: () => ({ eq: async () => ({ error: null }) }) };
        },
      };
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const chain: any = new Proxy(terminais, {
        get: (alvo, prop) => (prop in alvo ? alvo[prop as keyof typeof alvo] : () => chain),
      });
      return chain;
    },
    storage: { from: () => ({ download: downloadMock }) },
  }),
}));

// ffmpeg falso: o módulo de vídeo é o REAL, só o binário é trocado — o falso
// escreve no diretório de trabalho o que o comando pediria (a faixa de som ou
// os quadros) e termina com sucesso.
vi.mock("@/lib/messaging/media/video-derive", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/lib/messaging/media/video-derive")>();
  const { writeFile } = await import("node:fs/promises");
  const { join } = await import("node:path");
  return {
    ...real,
    deriveVideoText: (buffer: Buffer, deps: Parameters<typeof real.deriveVideoText>[1]) =>
      real.deriveVideoText(buffer, {
        ...deps,
        runFfmpeg: async (args: string[], cwd: string) => {
          if (args.includes("audio.ogg")) await writeFile(join(cwd, "audio.ogg"), Buffer.from([1, 2, 3]));
          else await writeFile(join(cwd, "frame-01.jpg"), Buffer.from([1]));
        },
      }),
  };
});

vi.mock("@/lib/messaging/media/derive", () => ({
  deriveMediaText: vi.fn(async () => "derivado de mentira"),
}));

const credencial = vi.hoisted(() => ({
  origemDaChave: "credencial_da_organizacao" as "credencial_da_organizacao" | "chave_da_instalacao",
  /**
   * `null` = a conversa é a Anthropic de sempre e há chave OpenAI (degrau 2).
   * Preenchido = a conversa é este modelo Google, que declara `audio`, e não há
   * chave OpenAI nenhuma — a escada desce ao degrau 4.
   */
  conversaGoogle: null as string | null,
  conversaOpenRouter: false,
  limiteConhecido: false,
  falhaUpdate: false,
  rejeitaUpdate: false,
  /** #5611: a org sem credencial de IA nenhuma, ou o resolvedor caindo por outro motivo. */
  falhaDoResolvedor: null as null | "sem_credencial" | "erro_passageiro",
}));
vi.mock("@/lib/agent-engine/edge/llm/credentials", () => {
  // O dublê precisa carregar o `name` da classe REAL: a classificação de erro
  // permanente (#5862, `lib/event-log/erro-de-configuracao.ts`) compara pelo
  // nome, e um dublê sem ele não representa `LlmNotConfiguredError` — passa a
  // representar "erro qualquer", que é justamente o que deve ser retentado.
  class LlmNotConfiguredError extends Error {
    override readonly name = "llm_not_configured";
  }
  return {
  LlmNotConfiguredError,
  resolveOrgLlmConfig: vi.fn(async (_db: unknown, _cfg: unknown, _org: string, override?: { provider?: string }) => {
    if (credencial.falhaDoResolvedor === "sem_credencial") throw new LlmNotConfiguredError("sem credencial de IA");
    if (credencial.falhaDoResolvedor === "erro_passageiro") throw new Error("conexão com o banco recusada");
    if ((credencial.conversaGoogle || credencial.conversaOpenRouter) && override?.provider === "openai") throw new Error("sem credencial openai");
    return {
      provider: credencial.conversaOpenRouter ? "openrouter" : credencial.conversaGoogle ? "google" : "anthropic",
      apiKey: "chave-do-binding",
      origemDaChave: credencial.origemDaChave,
      defaultModel: credencial.conversaOpenRouter ? "mistralai/modelo-controle" : credencial.conversaGoogle ?? "claude-haiku-4-5",
      params: {},
      enabledModels: [],
      orcamento: { modo: "off", tetoCents: 0, efetivoEm: null, limiarPct: 80 },
      orcamentoIndisponivelPorque: null,
    };
  }),
  };
});

vi.mock("@/lib/agent-engine/edge/llm/providers", () => ({
  createDefaultRegistry: () => ({
    anthropic: factoryMock,
    openai: factoryMock,
    openrouter: factoryMock,
    google: factoryMock,
  }),
  // A escada lê estes dois para o degrau OpenRouter (#3382); o mock tem de
  // exportá-los, senão o import do worker morre antes de qualquer caso.
  OPENROUTER_ENDPOINT: "https://openrouter.ai/api/v1",
  cabecalhosDeAtribuicaoOpenRouter: () => undefined,
  fetchDoProvedor: () => globalThis.fetch,
}));

vi.mock("@/lib/ai/pontos/capacidade-em-vigor", () => ({
  visaoEmVigor: vi.fn(async () => ({ enxerga: true, sabemos: true })),
}));

vi.mock("ai", () => ({
  generateText: vi.fn(async () => ({
    text: "descrição de mentira",
    usage: {
      inputTokens: 1200,
      outputTokens: 40,
      inputTokenDetails: { noCacheTokens: 1200, cacheReadTokens: 0, cacheWriteTokens: 0 },
    },
  })),
}));

vi.mock("@/lib/messaging/media/transcription", async (importOriginal) => ({
  ...(await importOriginal<typeof ModuloDeTranscricao>()),
  apiTranscriptionProvider: () => ({
    transcribe: transcribeDoSvcMock,
    ...(credencial.conversaOpenRouter ? { transcribeMedindo: transcribeMedindoDoSvcMock } : {}),
  }),
}));

// Os degraus OpenRouter (2b e 3) têm transcriber próprio
// (`transcription-openrouter-audio.ts`): o mesmo dublê medido, para os casos
// abaixo medirem o WORKER (linha de custo, duração, limite), não o transporte.
vi.mock("@/lib/messaging/media/transcription-openrouter-audio", () => {
  const duble = () => ({ transcribe: transcribeDoSvcMock, transcribeMedindo: transcribeMedindoDoSvcMock });
  return { openRouterAudioTranscriptionProvider: duble, openRouterSttProvider: duble };
});

const transcricaoDoEnv = vi.hoisted(() => ({ apiKey: "", baseUrl: "" }));
vi.mock("@/lib/env", async (importOriginal) => {
  const real = await importOriginal<{ env: Env }>();
  return {
    env: {
      ...real.env,
      get TRANSCRIPTION_API_KEY() {
        return transcricaoDoEnv.apiKey;
      },
      get TRANSCRIPTION_BASE_URL() {
        return transcricaoDoEnv.baseUrl;
      },
      TRANSCRIPTION_MODEL: "",
      TRANSCRIPTION_LANGUAGES: "",
      IA_DESTINOS_INTERNOS_PERMITIDOS: "",
    },
  };
});

import { deriveMessageMedia } from "@/workers/media-derive-worker";
import { esquecerDestinosInternos } from "@/lib/automation/destinos-internos-autorizados";
import { PONTO_TRANSCRICAO_DE_AUDIO, PONTO_VISAO_DE_IMAGEM } from "@/lib/ai/pontos/registro";
import { deriveMediaText, type DeriveDeps } from "@/lib/messaging/media/derive";
import type { Env } from "@/lib/env";
import { TranscriptionTooLargeError } from "@/lib/messaging/media/transcription";
import { logger } from "@/lib/logger";
import { TETO_DE_SAIDA_PADRAO } from "@/lib/agent-engine/edge/llm/run-model-call";
import { generateText } from "ai";

function eventRow() {
  return {
    id: "ev1",
    organization_id: "org1",
    event_type: "media.derive_requested",
    entity_kind: "message",
    entity_id: "msg1",
    payload: { message_id: "msg1" },
    metadata: {},
    consumed_by: [],
    attempts: 0,
  };
}

function depsDaChamada(): DeriveDeps {
  const deps = vi.mocked(deriveMediaText).mock.calls[0]?.[3];
  if (!deps) throw new Error("deriveMediaText não recebeu deps: a derivação parou antes");
  return deps;
}

function comAudio(): void {
  linhaDaMensagem = { ...linhaDaMensagem, type: "audio", media_mime: "audio/ogg", media_storage_path: "org1/conv1/msg1.ogg" };
}

beforeEach(() => {
  vi.clearAllMocks();
  // As chaves da instalação vêm do ambiente: sem isto um `.env.local` com elas
  // mudaria o degrau dos casos (o 2b vem antes do 3).
  vi.unstubAllEnvs();
  vi.stubEnv("OPENAI_API_KEY", "");
  vi.stubEnv("OPENROUTER_API_KEY", "");
  esquecerDestinosInternos();
  dns.resposta = [{ address: "93.184.216.34", family: 4 }];
  credencial.origemDaChave = "credencial_da_organizacao";
  credencial.conversaGoogle = null;
  credencial.conversaOpenRouter = false;
  credencial.limiteConhecido = false;
  credencial.falhaUpdate = false;
  credencial.rejeitaUpdate = false;
  credencial.falhaDoResolvedor = null;
  bindingDaVez = BINDING;
  settingsDaOrg = {};
  transcricaoDoEnv.apiKey = "";
  transcricaoDoEnv.baseUrl = "";
  linhaDaMensagem = {
    id: "msg1",
    organization_id: "org1",
    type: "image",
    media_mime: "image/jpeg",
    media_storage_path: "org1/conv1/msg1.jpg",
    media_derived_status: null,
  };
  downloadMock.mockResolvedValue({ data: { arrayBuffer: async () => new ArrayBuffer(8) }, error: null });
});

describe("worker de mídia: chamada paga grava em llm_calls", () => {
  it("visão que saiu grava uma linha no ponto da visão, com tokens e custo da tabela de preços", async () => {
    await deriveMessageMedia(eventRow());
    await depsDaChamada().describeImage(Buffer.from("jpeg"), "image/jpeg");

    expect(factoryMock).toHaveBeenCalled();
    expect(llmCallsInsertMock).toHaveBeenCalledTimes(1);
    const linha = llmCallsInsertMock.mock.calls[0]![0] as Record<string, unknown>;
    expect(linha).toMatchObject({
      organization_id: "org1",
      purpose: PONTO_VISAO_DE_IMAGEM,
      provider: "anthropic",
      model: "claude-haiku-4-5",
      input_tokens: 1200,
      output_tokens: 40,
      status: "ok",
    });
    // haiku-4-5: 1 USD/MTok de entrada, 5 de saída → (1200×1 + 40×5)/1e6 USD
    expect(linha.cost_cents).toBeCloseTo(((1200 * 1 + 40 * 5) / 1_000_000) * 100, 10);
    expect(typeof linha.latency_ms).toBe("number");
  });

  it("visão recusada por destino interno não grava linha", async () => {
    bindingDaVez = { ...BINDING, base_url: "http://169.254.169.254/v1" };

    await deriveMessageMedia(eventRow());
    await depsDaChamada().describeImage(Buffer.from("jpeg"), "image/jpeg");

    expect(factoryMock).not.toHaveBeenCalled();
    expect(llmCallsInsertMock).not.toHaveBeenCalled();
  });

  it("visão recusada por endereço da empresa com chave da instalação não grava linha", async () => {
    credencial.origemDaChave = "chave_da_instalacao";
    bindingDaVez = { ...BINDING, base_url: "https://gateway.publico.exemplo/v1" };

    await deriveMessageMedia(eventRow());
    await depsDaChamada().describeImage(Buffer.from("jpeg"), "image/jpeg");

    expect(factoryMock).not.toHaveBeenCalled();
    expect(llmCallsInsertMock).not.toHaveBeenCalled();
  });

  it("transcrição que saiu grava uma linha no ponto do áudio, com custo desconhecido (null, nunca 0)", async () => {
    comAudio();

    await deriveMessageMedia(eventRow());
    await depsDaChamada().transcriber.transcribe(Buffer.from("ogg"), "audio/ogg");

    expect(transcribeDoSvcMock).toHaveBeenCalled();
    expect(llmCallsInsertMock).toHaveBeenCalledTimes(1);
    expect(llmCallsInsertMock.mock.calls[0]![0]).toMatchObject({
      organization_id: "org1",
      purpose: PONTO_TRANSCRICAO_DE_AUDIO,
      provider: "openai",
      model: "whisper-1",
      input_tokens: 0,
      output_tokens: 0,
      cost_cents: null,
      status: "ok",
    });
  });

  it("transcrição pelo serviço grava o degrau da escada, que é o que a separa do furo de medição", async () => {
    comAudio();

    await deriveMessageMedia(eventRow());
    await depsDaChamada().transcriber.transcribe(Buffer.from("ogg"), "audio/ogg");

    expect(llmCallsInsertMock.mock.calls[0]![0]).toMatchObject({ origem_da_escolha: "padrao_openai_compativel" });
  });

  describe("degrau 2b: chave da instalação transcreve pela OpenRouter, whisper-1 de reserva", () => {
    function soChavesDaInstalacao(): void {
      comAudio();
      credencial.origemDaChave = "chave_da_instalacao";
      bindingDaVez = null;
      vi.stubEnv("OPENAI_API_KEY", "chave-openai-da-instalacao-de-controle");
      vi.stubEnv("OPENROUTER_API_KEY", "chave-openrouter-da-instalacao-de-controle");
    }
    // Volta ao estado do `beforeEach` de fora (chaves vazias).
    const restaurar = () => {
      vi.stubEnv("OPENAI_API_KEY", "");
      vi.stubEnv("OPENROUTER_API_KEY", "");
    };

    it("grava a linha da OpenRouter com a chave da instalação e a duração (base do débito por minuto)", async () => {
      soChavesDaInstalacao();
      transcribeMedindoDoSvcMock.mockResolvedValueOnce({
        texto: "bom dia", uso: null, custoCents: 0.035, segundos: 12.5,
      } as unknown as Awaited<ReturnType<typeof transcribeMedindoDoSvcMock>>);
      try {
        await deriveMessageMedia(eventRow());
        const texto = await depsDaChamada().transcriber.transcribe(Buffer.from("ogg"), "audio/ogg");

        expect(texto).toBe("bom dia");
        expect(transcribeDoSvcMock, "o whisper não pode ser chamado quando a OpenRouter respondeu").not.toHaveBeenCalled();
        expect(llmCallsInsertMock).toHaveBeenCalledTimes(1);
        expect(llmCallsInsertMock.mock.calls[0]![0]).toMatchObject({
          purpose: PONTO_TRANSCRICAO_DE_AUDIO,
          provider: "openrouter",
          model: "microsoft/mai-transcribe-2",
          origem_da_escolha: "openrouter_da_instalacao",
          origem_da_chave: "chave_da_instalacao",
          input_tokens: 0,
          output_tokens: 0,
          cost_cents: 0.035,
          audio_seconds: 12.5,
          status: "ok",
        });
      } finally {
        restaurar();
      }
    });

    it("OpenRouter falhou: o whisper-1 da instalação responde, e cada chamada tem a sua linha", async () => {
      soChavesDaInstalacao();
      transcribeMedindoDoSvcMock.mockRejectedValueOnce(new Error("transcription_502"));
      try {
        await deriveMessageMedia(eventRow());
        const texto = await depsDaChamada().transcriber.transcribe(Buffer.from("ogg"), "audio/ogg");

        expect(texto).toBe("transcrição de mentira");
        expect(transcribeDoSvcMock).toHaveBeenCalledTimes(1);
        expect(llmCallsInsertMock).toHaveBeenCalledTimes(2);
        expect(llmCallsInsertMock.mock.calls[0]![0]).toMatchObject({
          provider: "openrouter",
          origem_da_escolha: "openrouter_da_instalacao",
          status: "erro",
        });
        expect(llmCallsInsertMock.mock.calls[1]![0]).toMatchObject({
          provider: "openai",
          model: "whisper-1",
          origem_da_escolha: "padrao_openai_compativel",
          origem_da_chave: "chave_da_instalacao",
          status: "ok",
        });
      } finally {
        restaurar();
      }
    });

    it("credencial OpenAI da PRÓPRIA organização continua no whisper-1, mesmo com a OpenRouter da instalação", async () => {
      comAudio();
      vi.stubEnv("OPENROUTER_API_KEY", "chave-openrouter-da-instalacao-de-controle");
      try {
        await deriveMessageMedia(eventRow());
        await depsDaChamada().transcriber.transcribe(Buffer.from("ogg"), "audio/ogg");

        expect(transcribeMedindoDoSvcMock).not.toHaveBeenCalled();
        expect(llmCallsInsertMock.mock.calls[0]![0]).toMatchObject({
          model: "whisper-1",
          origem_da_escolha: "padrao_openai_compativel",
          origem_da_chave: "credencial_da_organizacao",
        });
      } finally {
        restaurar();
      }
    });
  });

  it("persiste o custo medido pelo serviço OpenRouter sem estimar preço por tokens", async () => {
    comAudio();
    credencial.conversaOpenRouter = true;
    bindingDaVez = null;

    await deriveMessageMedia(eventRow());
    await depsDaChamada().transcriber.transcribe(Buffer.from("controle"), "audio/ogg");

    expect(transcribeMedindoDoSvcMock).toHaveBeenCalledTimes(1);
    expect(llmCallsInsertMock).toHaveBeenCalledTimes(1);
    expect(llmCallsInsertMock.mock.calls[0]![0]).toMatchObject({
      organization_id: "org1",
      provider: "openrouter",
      origem_da_escolha: "padrao_openrouter",
      input_tokens: 0,
      output_tokens: 0,
      cost_cents: 0.0508,
    });
  });

  it("grava a duração do áudio que o serviço informou, que é a base do débito no plano", async () => {
    comAudio();
    credencial.conversaOpenRouter = true;
    bindingDaVez = null;
    transcribeMedindoDoSvcMock.mockResolvedValueOnce({
      texto: "transcrição de mentira", uso: null, custoCents: 0.0508, segundos: 12.5,
    } as Awaited<ReturnType<typeof transcribeMedindoDoSvcMock>>);

    await deriveMessageMedia(eventRow());
    await depsDaChamada().transcriber.transcribe(Buffer.from("controle"), "audio/ogg");

    expect(llmCallsInsertMock.mock.calls[0]![0]).toMatchObject({ purpose: PONTO_TRANSCRICAO_DE_AUDIO, audio_seconds: 12.5 });
  });

  it("transcrição que voltou vazia não leva duração, então não desconta do plano", async () => {
    comAudio();
    credencial.conversaOpenRouter = true;
    bindingDaVez = null;
    transcribeMedindoDoSvcMock.mockResolvedValueOnce({
      texto: "  ", uso: null, custoCents: 0.0508, segundos: 12.5,
    } as Awaited<ReturnType<typeof transcribeMedindoDoSvcMock>>);

    await deriveMessageMedia(eventRow());
    await depsDaChamada().transcriber.transcribe(Buffer.from("controle"), "audio/ogg");

    expect(llmCallsInsertMock.mock.calls[0]![0]).toMatchObject({ audio_seconds: null });
  });

  it("o limite conhecido termina em failed já na primeira tentativa, sem chamada de custo", async () => {
    comAudio();
    credencial.conversaOpenRouter = true;
    credencial.limiteConhecido = true;
    bindingDaVez = null;
    // O tamanho/zero fetch são medidos no contrato do provider. Aqui o dublê
    // devolve a recusa tipada para medir o tratamento pelo worker real.
    transcribeMedindoDoSvcMock.mockRejectedValueOnce(new TranscriptionTooLargeError(25_000_000));
    vi.mocked(deriveMediaText).mockImplementationOnce(async (_tipo, audio, mime, deps) =>
      deps.transcriber.transcribe(audio, mime));

    const resultado = await deriveMessageMedia(eventRow());

    expect(resultado).toMatchObject({ status: "skipped", detail: "transcription_audio_too_large" });
    expect(atualizacoesDaMensagem).toHaveBeenCalledWith(expect.objectContaining({
      media_derived_status: "failed",
      metadata: expect.objectContaining({ media_derived_motivo: expect.stringContaining("25 MB") }),
    }));
    expect(llmCallsInsertMock).not.toHaveBeenCalled();
  });

  it.each(["erro", "rejeicao"])("não declara o limite terminado quando o UPDATE de failed devolve %s", async (modo) => {
    comAudio();
    credencial.conversaOpenRouter = true;
    credencial.limiteConhecido = true;
    credencial.falhaUpdate = true;
    credencial.rejeitaUpdate = modo === "rejeicao";
    bindingDaVez = null;
    transcribeMedindoDoSvcMock.mockRejectedValueOnce(new TranscriptionTooLargeError(25_000_000));
    vi.mocked(deriveMediaText).mockImplementationOnce(async (_tipo, audio, mime, deps) =>
      deps.transcriber.transcribe(audio, mime));

    const resultado = await deriveMessageMedia(eventRow());

    expect(resultado.status).toBe("error");
    expect(llmCallsInsertMock).not.toHaveBeenCalled();
  });

  it("transcrição pelo modelo da organização (degrau 4) grava tokens e o custo da tabela de preços", async () => {
    comAudio();
    credencial.conversaGoogle = "gemini-2.5-flash";
    bindingDaVez = null;

    await deriveMessageMedia(eventRow());
    const texto = await depsDaChamada().transcriber.transcribe(Buffer.from("ogg"), "audio/ogg");

    // O áudio foi ao MODELO, não ao serviço de transcrição.
    expect(transcribeDoSvcMock).not.toHaveBeenCalled();
    expect(texto).toBe("descrição de mentira");
    expect(llmCallsInsertMock).toHaveBeenCalledTimes(1);
    const linha = llmCallsInsertMock.mock.calls[0]![0] as Record<string, unknown>;
    expect(linha).toMatchObject({
      organization_id: "org1",
      purpose: PONTO_TRANSCRICAO_DE_AUDIO,
      provider: "google",
      model: "gemini-2.5-flash",
      origem_da_escolha: "modelo_da_organizacao",
      input_tokens: 1200,
      output_tokens: 40,
      status: "ok",
    });
    // gemini-2.5-flash: 0,30 USD/MTok de entrada, 2,50 de saída
    expect(linha.cost_cents).toBeCloseTo(((1200 * 0.3 + 40 * 2.5) / 1_000_000) * 100, 10);
  });

  it("degrau 4 com modelo fora da tabela de preços grava os tokens e custo null — nunca 0", async () => {
    comAudio();
    credencial.conversaGoogle = "gemini-modelo-que-ninguem-precificou";
    bindingDaVez = null;

    await deriveMessageMedia(eventRow());
    await depsDaChamada().transcriber.transcribe(Buffer.from("ogg"), "audio/ogg");

    expect(llmCallsInsertMock.mock.calls[0]![0]).toMatchObject({
      origem_da_escolha: "modelo_da_organizacao",
      input_tokens: 1200,
      cost_cents: null,
    });
  });

  it("transcrição recusada por destino interno não grava linha", async () => {
    comAudio();
    transcricaoDoEnv.apiKey = "chave-do-servico";
    transcricaoDoEnv.baseUrl = "http://169.254.169.254/v1";

    await deriveMessageMedia(eventRow());
    await depsDaChamada().transcriber.transcribe(Buffer.from("ogg"), "audio/ogg");

    expect(transcribeDoSvcMock).not.toHaveBeenCalled();
    expect(llmCallsInsertMock).not.toHaveBeenCalled();
  });

  it("transcrição que falha no provedor grava a linha de erro e o erro continua subindo", async () => {
    comAudio();
    transcribeDoSvcMock.mockRejectedValueOnce(new Error("transcription_401"));

    await deriveMessageMedia(eventRow());
    await expect(depsDaChamada().transcriber.transcribe(Buffer.from("ogg"), "audio/ogg")).rejects.toThrow(
      "transcription_401",
    );

    expect(llmCallsInsertMock).toHaveBeenCalledTimes(1);
    const linha = llmCallsInsertMock.mock.calls[0]![0] as Record<string, unknown>;
    expect(linha).toMatchObject({
      organization_id: "org1",
      purpose: PONTO_TRANSCRICAO_DE_AUDIO,
      status: "erro",
      cost_cents: null,
      input_tokens: 0,
    });
    expect(String(linha.error_message)).toContain("transcription_401");
    expect(typeof linha.error_code).toBe("string");
  });

  it("visão que falha no provedor grava a linha de erro e o erro continua subindo", async () => {
    const { generateText } = await import("ai");
    vi.mocked(generateText).mockRejectedValueOnce(Object.assign(new Error("invalid x-api-key"), { statusCode: 401 }));

    await deriveMessageMedia(eventRow());
    await expect(depsDaChamada().describeImage(Buffer.from("jpeg"), "image/jpeg")).rejects.toThrow("invalid x-api-key");

    expect(llmCallsInsertMock).toHaveBeenCalledTimes(1);
    expect(llmCallsInsertMock.mock.calls[0]![0]).toMatchObject({
      organization_id: "org1",
      purpose: PONTO_VISAO_DE_IMAGEM,
      status: "erro",
      cost_cents: null,
      http_status: 401,
    });
  });
});

describe("interruptor da empresa \"Transcrever áudios\"", () => {
  it("desligado: o áudio não é baixado nem transcrito, e a mídia fica pulada (terminal)", async () => {
    comAudio();
    settingsDaOrg = { crm: { transcrever_audios: false } };

    const r = await deriveMessageMedia(eventRow());

    expect(r).toMatchObject({ status: "skipped", detail: "transcricao_desligada" });
    expect(downloadMock).not.toHaveBeenCalled();
    expect(deriveMediaText).not.toHaveBeenCalled();
    expect(transcribeDoSvcMock).not.toHaveBeenCalled();
    expect(llmCallsInsertMock).not.toHaveBeenCalled();
    expect(atualizacoesDaMensagem).toHaveBeenCalledWith({ media_derived_status: "skipped" });
  });

  it("sem a configuração, a empresa transcreve (padrão ligado)", async () => {
    comAudio();

    await deriveMessageMedia(eventRow());
    await depsDaChamada().transcriber.transcribe(Buffer.from("ogg"), "audio/ogg");

    expect(transcribeDoSvcMock).toHaveBeenCalled();
  });

  it("vídeo com o interruptor desligado lê os quadros e NÃO transcreve a fala", async () => {
    linhaDaMensagem = { ...linhaDaMensagem, type: "video", media_mime: "video/mp4", media_storage_path: "org1/conv1/msg1.mp4" };
    settingsDaOrg = { crm: { transcrever_audios: false } };

    await deriveMessageMedia(eventRow());
    const texto = await depsDaChamada().deriveVideo!(Buffer.from("mp4"), "video/mp4");

    expect(transcribeDoSvcMock).not.toHaveBeenCalled();
    expect(texto).toContain("Cenas do vídeo:");
    expect(texto).not.toContain("Transcrição do áudio do vídeo");
  });

  it("vídeo com o interruptor ligado transcreve a fala", async () => {
    linhaDaMensagem = { ...linhaDaMensagem, type: "video", media_mime: "video/mp4", media_storage_path: "org1/conv1/msg1.mp4" };

    await deriveMessageMedia(eventRow());
    const texto = await depsDaChamada().deriveVideo!(Buffer.from("mp4"), "video/mp4");

    expect(transcribeDoSvcMock).toHaveBeenCalledTimes(1);
    expect(texto).toContain("Transcrição do áudio do vídeo: transcrição de mentira");
  });

  it("desligado não alcança a imagem: a visão continua", async () => {
    settingsDaOrg = { crm: { transcrever_audios: false } };

    await deriveMessageMedia(eventRow());

    expect(deriveMediaText).toHaveBeenCalled();
  });
});

describe("#5611: organização sem credencial de IA, instalação com serviço de transcrição", () => {
  beforeEach(() => {
    bindingDaVez = null;
    credencial.falhaDoResolvedor = "sem_credencial";
    transcricaoDoEnv.apiKey = "chave-do-servico";
    transcricaoDoEnv.baseUrl = "https://transcricao.exemplo/v1";
  });

  it("o áudio chega ao serviço de transcrição da instalação", async () => {
    comAudio();

    await deriveMessageMedia(eventRow());
    await depsDaChamada().transcriber.transcribe(Buffer.from("ogg"), "audio/ogg");

    expect(transcribeDoSvcMock).toHaveBeenCalled();
  });

  it("no vídeo, o quadro que pediria o modelo de imagem sai vazio, sem chamada", async () => {
    linhaDaMensagem = { ...linhaDaMensagem, type: "video", media_mime: "video/mp4", media_storage_path: "org1/conv1/msg1.mp4" };

    await deriveMessageMedia(eventRow());

    await expect(depsDaChamada().describeImage(Buffer.from("jpeg"), "image/jpeg")).resolves.toBe("");
    expect(vi.mocked(generateText)).not.toHaveBeenCalled();
  });

  it("a imagem para JÁ na primeira passada, com o recibo do desfecho terminal (#5862)", async () => {
    credencial.limiteConhecido = true; // o dublê só encadeia `.filter` (guarda LGPD) neste modo
    const r = await deriveMessageMedia(eventRow());

    // Antes (#5611) isto era `error` — o dreno reagendava em 2^n e a foto
    // esperava a quinta tentativa, com o turno refém do teto de 120s. Falta de
    // credencial não melhora esperando: agora encerra e avisa na primeira.
    expect(r).toMatchObject({ status: "skipped", detail: "credencial_ausente" });
    expect(atualizacoesDaMensagem).toHaveBeenCalledWith(
      expect.objectContaining({ media_derived_status: "failed" }),
    );
    expect(vi.mocked(deriveMediaText)).not.toHaveBeenCalled();
  });

  it("controle: erro passageiro do resolvedor no áudio sobe e vira nova tentativa", async () => {
    comAudio();
    credencial.falhaDoResolvedor = "erro_passageiro";

    const r = await deriveMessageMedia(eventRow());

    expect(r).toMatchObject({ status: "error", detail: "conexão com o banco recusada" });
    expect(vi.mocked(deriveMediaText)).not.toHaveBeenCalled();
  });
});

describe("as constantes de purpose da mídia casam com o registro de pontos", () => {
  it("cada uma é o id de uma entrada — senão a linha em llm_calls fica sem rótulo em Execuções", async () => {
    const { PONTO_POR_ID } = await import("@/lib/ai/pontos/registro");
    expect(PONTO_POR_ID.get(PONTO_TRANSCRICAO_DE_AUDIO)?.registraEm).toBe("llm_calls");
    expect(PONTO_POR_ID.get(PONTO_VISAO_DE_IMAGEM)).toBeDefined();
  });
});
