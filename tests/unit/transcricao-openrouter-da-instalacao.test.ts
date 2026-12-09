/**
 * Transcrição pela OpenRouter da INSTALAÇÃO, antes do whisper-1 (09/12/2026).
 *
 * Medido numa organização real (05–09/12): 52 transcrições custaram US$ 0,118
 * de US$ 0,206 de IA (57%), todas no `whisper-1` com a `OPENAI_API_KEY` da
 * instalação. O `microsoft/mai-transcribe-2` na OpenRouter ouve o mesmo áudio
 * por US$ 0,10 a hora (o whisper-1 cobra US$ 0,36). O que estes casos prendem:
 *
 *  - a ORDEM nova: chave da instalação sem configuração explícita → OpenRouter
 *    primeiro, com o whisper-1 da instalação como reserva;
 *  - o que NÃO muda: credencial OpenAI da organização, ElevenLabs escolhido,
 *    `TRANSCRIPTION_API_KEY`, e `TRANSCRIPTION_MODEL`/`TRANSCRIPTION_BASE_URL`
 *    explícitos continuam com a precedência de antes;
 *  - o contrato dos transcribers: o MAI em `/audio/transcriptions` (JSON com
 *    `input_audio` e `language`, custo de `usage.cost` ou US$ 0,10/h pela
 *    duração); um modelo de conversa com áudio por `TRANSCRIPTION_OPENROUTER_MODEL`
 *    em `/chat/completions`, com prompt fiel.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type * as ModuloDeEnv from "@/lib/env";

const doEnv = vi.hoisted(() => ({ apiKey: "", baseUrl: "", model: "", languages: "", modeloOpenrouter: "" }));
vi.mock("@/lib/env", async (importOriginal) => {
  const real = await importOriginal<typeof ModuloDeEnv>();
  return {
    env: {
      ...real.env,
      get TRANSCRIPTION_API_KEY() {
        return doEnv.apiKey;
      },
      get TRANSCRIPTION_BASE_URL() {
        return doEnv.baseUrl;
      },
      get TRANSCRIPTION_MODEL() {
        return doEnv.model;
      },
      get TRANSCRIPTION_LANGUAGES() {
        return doEnv.languages;
      },
      get TRANSCRIPTION_OPENROUTER_MODEL() {
        return doEnv.modeloOpenrouter;
      },
    },
  };
});

import { decidirTranscricao, MOTIVOS_DA_TRANSCRICAO } from "@/lib/messaging/media/escada-de-transcricao";
import {
  duracaoDoStderr,
  openRouterAudioTranscriptionProvider,
  openRouterSttProvider,
  promptDeTranscricaoFiel,
} from "@/lib/messaging/media/transcription-openrouter-audio";

/** Chaves de CONTROLE: valores inventados, nunca segredo de verdade. */
const OPENAI_DA_INSTALACAO = "chave-openai-da-instalacao-de-controle";
const OPENAI_DA_ORG = "chave-openai-da-org-de-controle";
const OPENROUTER_DA_INSTALACAO = "chave-openrouter-da-instalacao-de-controle";

interface Chamada {
  url: string;
  init: RequestInit;
}
let chamadas: Chamada[] = [];

beforeEach(() => {
  chamadas = [];
  doEnv.apiKey = "";
  doEnv.baseUrl = "";
  doEnv.model = "";
  doEnv.languages = "";
  doEnv.modeloOpenrouter = "";
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
      chamadas.push({ url: String(input), init });
      const url = String(input);
      const corpo = url.endsWith("/chat/completions")
        ? { choices: [{ message: { content: "bom dia" } }], usage: { prompt_tokens: 400, completion_tokens: 3, cost: 0.00012 } }
        : url.startsWith("https://openrouter.ai/")
          ? { text: "bom dia", usage: { seconds: 9.2, cost: 0.000255 } }
          : { text: "bom dia pelo whisper" };
      return Response.json(corpo);
    }),
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
});

/** A instalação típica: as duas chaves no `.env`, nenhuma credencial da organização. */
function daInstalacao(extra: Partial<Parameters<typeof decidirTranscricao>[0]> = {}) {
  return decidirTranscricao({
    conversa: { provider: "openrouter", apiKey: OPENROUTER_DA_INSTALACAO, modelId: "anthropic/claude-haiku-4.5" },
    chaveOpenai: async () => OPENAI_DA_INSTALACAO,
    chaveOpenaiEhDaInstalacao: () => true,
    openrouterDaInstalacao: async () => OPENROUTER_DA_INSTALACAO,
    ...extra,
  });
}

describe("ordem nova: chave da instalação transcreve pela OpenRouter, whisper-1 de reserva", () => {
  it("sem configuração explícita, a OpenRouter vem antes do whisper-1 da instalação", async () => {
    const decisao = await daInstalacao();

    expect(decisao.origem).toBe("openrouter_da_instalacao");
    expect(decisao.motivo).toBe(MOTIVOS_DA_TRANSCRICAO.openrouterDaInstalacao);
    expect(decisao.anuncio).toEqual({ provider: "openrouter", modelId: "microsoft/mai-transcribe-2" });
    expect(decisao.reserva?.origem).toBe("padrao_openai_compativel");
    expect(decisao.reserva?.anuncio).toEqual({ provider: "openai", modelId: "whisper-1" });

    expect(await decisao.transcriber!.transcribe(Buffer.from("controle"), "audio/ogg")).toBe("bom dia");
    expect(chamadas).toHaveLength(1);
    expect(chamadas[0]!.url).toBe("https://openrouter.ai/api/v1/audio/transcriptions");
    expect(JSON.parse(String(chamadas[0]!.init.body)).model).toBe("microsoft/mai-transcribe-2");
    expect((chamadas[0]!.init.headers as Record<string, string>).Authorization).toBe(`Bearer ${OPENROUTER_DA_INSTALACAO}`);
  });

  it("a reserva é o whisper-1 com a chave OpenAI da instalação, em api.openai.com", async () => {
    const decisao = await daInstalacao();
    expect(await decisao.reserva!.transcriber.transcribe(Buffer.from("controle"), "audio/ogg")).toBe("bom dia pelo whisper");
    expect(chamadas[0]!.url).toBe("https://api.openai.com/v1/audio/transcriptions");
    expect((chamadas[0]!.init.headers as Record<string, string>).Authorization).toBe(`Bearer ${OPENAI_DA_INSTALACAO}`);
    expect((chamadas[0]!.init.body as FormData).get("model")).toBe("whisper-1");
  });

  it("só OpenRouter na instalação (sem OPENAI_API_KEY): transcreve sem reserva", async () => {
    const decisao = await daInstalacao({ chaveOpenai: async () => null });
    expect(decisao.origem).toBe("openrouter_da_instalacao");
    expect(decisao.reserva).toBeNull();
  });

  it("a chave da instalação vai sempre ao endpoint da INSTALAÇÃO, nunca ao endereço da conversa", async () => {
    const decisao = await daInstalacao({
      conversa: {
        provider: "openrouter",
        apiKey: "outra",
        modelId: "x/y",
        baseUrl: "https://gateway-da-org.exemplo.invalid/api/v1",
      },
    });
    await decisao.transcriber!.transcribe(Buffer.from("controle"), "audio/ogg");
    expect(new URL(chamadas[0]!.url).host).toBe("openrouter.ai");
  });

  it("TRANSCRIPTION_OPENROUTER_MODEL com um modelo de conversa com áudio troca o protocolo para /chat/completions", async () => {
    doEnv.modeloOpenrouter = "google/gemini-2.5-flash-lite";
    const decisao = await daInstalacao();
    expect(decisao.anuncio.modelId).toBe("google/gemini-2.5-flash-lite");
    expect(await decisao.transcriber!.transcribe(Buffer.from("controle"), "audio/ogg")).toBe("bom dia");
    expect(chamadas[0]!.url).toBe("https://openrouter.ai/api/v1/chat/completions");
    expect(JSON.parse(String(chamadas[0]!.init.body)).model).toBe("google/gemini-2.5-flash-lite");
  });

  it("TRANSCRIPTION_OPENROUTER_MODEL com outro modelo de transcrição segue em /audio/transcriptions", async () => {
    doEnv.modeloOpenrouter = "openai/gpt-4o-mini-transcribe";
    const decisao = await daInstalacao();
    await decisao.transcriber!.transcribe(Buffer.from("controle"), "audio/ogg");
    expect(chamadas[0]!.url).toBe("https://openrouter.ai/api/v1/audio/transcriptions");
    expect(JSON.parse(String(chamadas[0]!.init.body)).model).toBe("openai/gpt-4o-mini-transcribe");
  });

  it("TRANSCRIPTION_LANGUAGES sozinho não é configuração explícita: a OpenRouter segue, com o idioma no pedido", async () => {
    doEnv.languages = "es,pt";
    const decisao = await daInstalacao();
    expect(decisao.origem).toBe("openrouter_da_instalacao");
    await decisao.transcriber!.transcribe(Buffer.from("controle"), "audio/ogg");
    expect(JSON.parse(String(chamadas[0]!.init.body)).language).toBe("es");
  });
});

describe("o que não muda: chave própria e configuração explícita mantêm a precedência", () => {
  it("credencial OpenAI da PRÓPRIA organização continua no whisper-1, sem consultar a OpenRouter da instalação", async () => {
    const openrouter = vi.fn(async () => OPENROUTER_DA_INSTALACAO);
    const decisao = await decidirTranscricao({
      conversa: null,
      chaveOpenai: async () => OPENAI_DA_ORG,
      chaveOpenaiEhDaInstalacao: () => false,
      openrouterDaInstalacao: openrouter,
    });
    expect(decisao.origem).toBe("padrao_openai_compativel");
    expect(decisao.reserva ?? null).toBeNull();
    expect(openrouter).not.toHaveBeenCalled();
  });

  it("quem não informa de quem é a chave OpenAI fica no comportamento de antes (degrau 2)", async () => {
    const decisao = await decidirTranscricao({
      conversa: null,
      chaveOpenai: async () => OPENAI_DA_ORG,
      openrouterDaInstalacao: async () => OPENROUTER_DA_INSTALACAO,
    });
    expect(decisao.origem).toBe("padrao_openai_compativel");
  });

  it("ElevenLabs escolhido no painel continua antes de tudo", async () => {
    const decisao = await daInstalacao({
      elevenlabsEscolhido: async () => ({ apiKey: "chave-elevenlabs-de-controle", modelId: "scribe_v1" }),
    });
    expect(decisao.origem).toBe("elevenlabs_escolhido");
  });

  it("TRANSCRIPTION_API_KEY da instalação continua antes de tudo", async () => {
    doEnv.apiKey = "chave-do-servico-de-controle";
    const decisao = await daInstalacao();
    expect(decisao.origem).toBe("servico_da_instalacao");
  });

  it.each([
    ["TRANSCRIPTION_MODEL", () => (doEnv.model = "gpt-transcribe"), "gpt-transcribe"],
    ["TRANSCRIPTION_BASE_URL", () => (doEnv.baseUrl = "https://api.groq.com/openai/v1"), "whisper-1"],
  ])("%s explícito mantém a instalação no whisper da OpenAI, como antes", async (_nome, configurar, modelo) => {
    configurar();
    const openrouter = vi.fn(async () => OPENROUTER_DA_INSTALACAO);
    const decisao = await daInstalacao({ openrouterDaInstalacao: openrouter });
    expect(decisao.origem).toBe("padrao_openai_compativel");
    expect(decisao.anuncio.modelId).toBe(modelo);
    expect(openrouter).not.toHaveBeenCalled();
  });

  it("sem OPENROUTER_API_KEY na instalação, o whisper-1 da instalação segue como sempre", async () => {
    const decisao = await daInstalacao({ openrouterDaInstalacao: async () => null });
    expect(decisao.origem).toBe("padrao_openai_compativel");
  });
});

describe("transcriber do MAI: /audio/transcriptions com input_audio, custo e duração", () => {
  const conversorWav = vi.fn(async () => ({ audio: Buffer.from("wav-convertido"), format: "wav", segundos: 30 }));
  function stt(fetchImpl: typeof fetch, languages: string[] = ["pt"]) {
    return openRouterSttProvider(
      { apiKey: "k", baseUrl: "https://openrouter.ai/api/v1", model: "microsoft/mai-transcribe-2", languages },
      fetchImpl,
      conversorWav,
    );
  }

  it("manda JSON com o áudio convertido e o idioma; custo de usage.cost e duração de usage.seconds", async () => {
    const fetchImpl = vi.fn<typeof fetch>(async () =>
      Response.json({ text: " Hello, this is a transcription. ", usage: { seconds: 9.2, total_tokens: 113, cost: 0.000508 } }),
    );
    const r = await stt(fetchImpl).transcribeMedindo!(Buffer.from("ogg"), "audio/ogg; codecs=opus");
    expect(r).toEqual({ texto: "Hello, this is a transcription.", uso: null, custoCents: 0.0508, segundos: 9.2 });
    const [url, init] = fetchImpl.mock.calls[0]!;
    expect(String(url)).toBe("https://openrouter.ai/api/v1/audio/transcriptions");
    expect(JSON.parse(String(init!.body))).toEqual({
      model: "microsoft/mai-transcribe-2",
      input_audio: { data: Buffer.from("wav-convertido").toString("base64"), format: "wav" },
      language: "pt",
    });
  });

  it("sem usage.cost, US$ 0,10 por hora pela duração (a de usage.seconds, senão a medida)", async () => {
    const semCusto = vi.fn<typeof fetch>(async () => Response.json({ text: "oi", usage: { seconds: 3600 } }));
    expect((await stt(semCusto).transcribeMedindo!(Buffer.from("x"), "audio/ogg")).custoCents).toBeCloseTo(10, 6);

    const semNada = vi.fn<typeof fetch>(async () => Response.json({ text: "oi" }));
    const r = await stt(semNada).transcribeMedindo!(Buffer.from("x"), "audio/ogg");
    expect(r.segundos).toBe(30);
    expect(r.custoCents).toBeCloseTo((30 / 3600) * 10, 6);
  });

  it("sem idioma no .env, o campo language não vai (o serviço detecta)", async () => {
    const fetchImpl = vi.fn<typeof fetch>(async () => Response.json({ text: "oi" }));
    await stt(fetchImpl, []).transcribe(Buffer.from("x"), "audio/ogg");
    expect(JSON.parse(String(fetchImpl.mock.calls[0]![1]!.body))).not.toHaveProperty("language");
  });

  it("HTTP de erro LANÇA (é o que aciona a reserva no worker)", async () => {
    const fetchImpl = vi.fn<typeof fetch>(async () => new Response("x", { status: 503 }));
    await expect(stt(fetchImpl).transcribe(Buffer.from("x"), "audio/ogg")).rejects.toThrow("transcription_503");
  });
});

describe("transcriber de conversa com áudio (alternativa pela env): input_audio, prompt fiel, custo e duração", () => {
  const conversor = vi.fn(async () => ({ audio: Buffer.from("mp3-convertido"), format: "mp3", segundos: 12.5 }));

  function provedor(fetchImpl: typeof fetch) {
    return openRouterAudioTranscriptionProvider(
      { apiKey: "k", baseUrl: "https://openrouter.ai/api/v1/", model: "google/gemini-2.5-flash-lite", languages: ["pt"] },
      fetchImpl,
      conversor,
    );
  }

  it("manda o áudio convertido como input_audio e devolve tokens, custo de usage.cost e a duração da conversão", async () => {
    const fetchImpl = vi.fn<typeof fetch>(async () =>
      Response.json({
        choices: [{ message: { content: "  oi, tudo bem?  " } }],
        usage: { prompt_tokens: 410, completion_tokens: 6, cost: 0.000125, prompt_tokens_details: { audio_tokens: 400 } },
      }),
    );
    const r = await provedor(fetchImpl).transcribeMedindo!(Buffer.from("ogg"), "audio/ogg; codecs=opus");

    expect(r).toEqual({
      texto: "oi, tudo bem?",
      uso: { inputTokens: 410, outputTokens: 6, cacheReadTokens: 0, cacheWriteTokens: 0 },
      custoCents: 0.0125,
      segundos: 12.5,
    });
    const [url, init] = fetchImpl.mock.calls[0]!;
    expect(String(url)).toBe("https://openrouter.ai/api/v1/chat/completions");
    const corpo = JSON.parse(String(init!.body));
    expect(corpo.temperature).toBe(0);
    expect(corpo.messages[0].content[1]).toEqual({
      type: "input_audio",
      input_audio: { data: Buffer.from("mp3-convertido").toString("base64"), format: "mp3" },
    });
    expect(corpo.messages[0].content[0].text).toBe(promptDeTranscricaoFiel(["pt"]));
  });

  it("sem usage.cost, o custo sai da tabela de preços com a tarifa de ÁUDIO para os tokens de áudio", async () => {
    const fetchImpl = vi.fn<typeof fetch>(async () =>
      Response.json({
        choices: [{ message: { content: "oi" } }],
        usage: { prompt_tokens: 1_000_000, completion_tokens: 0, prompt_tokens_details: { audio_tokens: 1_000_000 } },
      }),
    );
    const r = await provedor(fetchImpl).transcribeMedindo!(Buffer.from("ogg"), "audio/ogg");
    // 1M tokens de áudio a US$ 0,30 = 30 centavos (a tarifa de texto daria 10).
    expect(r.custoCents).toBeCloseTo(30, 6);
  });

  it("sem usage nenhum, custo e uso ficam desconhecidos (null), nunca zero", async () => {
    const fetchImpl = vi.fn<typeof fetch>(async () => Response.json({ choices: [{ message: { content: "oi" } }] }));
    const r = await provedor(fetchImpl).transcribeMedindo!(Buffer.from("ogg"), "audio/ogg");
    expect(r.uso).toBeNull();
    expect(r.custoCents).toBeNull();
  });

  it("HTTP de erro LANÇA (é o que aciona a reserva no worker)", async () => {
    const fetchImpl = vi.fn<typeof fetch>(async () => new Response("x", { status: 502 }));
    await expect(provedor(fetchImpl).transcribe(Buffer.from("ogg"), "audio/ogg")).rejects.toThrow("transcription_502");
  });

  it("conversão falhou: formato aceito sai como veio, sem duração; formato recusado lança", async () => {
    const fetchImpl = vi.fn<typeof fetch>(async () => Response.json({ choices: [{ message: { content: "oi" } }] }));
    const quebrado = vi.fn(async () => {
      throw new Error("ffmpeg_spawn_failed");
    });
    const p = openRouterAudioTranscriptionProvider(
      { apiKey: "k", baseUrl: "https://openrouter.ai/api/v1", model: "m" },
      fetchImpl,
      quebrado,
    );
    const r = await p.transcribeMedindo!(Buffer.from("ogg"), "audio/ogg");
    expect(r.segundos).toBeNull();
    expect(JSON.parse(String(fetchImpl.mock.calls[0]![1]!.body)).messages[0].content[1].input_audio.format).toBe("ogg");

    await expect(p.transcribe(Buffer.from("webm"), "audio/webm")).rejects.toThrow("transcription_audio_conversion_failed");
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it("o prompt pede transcrição literal, sem resumir nem responder, no idioma falado", () => {
    const sem = promptDeTranscricaoFiel([]);
    expect(sem).toMatch(/literalmente/);
    expect(sem).toMatch(/não resuma/);
    expect(sem).toMatch(/não responda/);
    expect(sem).toMatch(/idioma em que o áudio foi falado/);
    expect(promptDeTranscricaoFiel(["pt", "es"])).toMatch(/pt ou es/);
  });

  it("a duração sai do último time= do ffmpeg, ou do Duration: da entrada", () => {
    expect(duracaoDoStderr("Duration: 00:00:07.20, start\nsize= 10kB time=00:00:07.18 bitrate")).toBeCloseTo(7.18, 6);
    expect(duracaoDoStderr("  Duration: 00:01:02.50, start: 0")).toBeCloseTo(62.5, 6);
    expect(duracaoDoStderr("nada aqui")).toBeNull();
  });
});
