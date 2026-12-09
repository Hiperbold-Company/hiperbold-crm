/**
 * Transcrição pela OpenRouter, com dois protocolos (09/12/2026).
 *
 * Por que existe: o `whisper-1` da OpenAI cobra US$ 0,006 por minuto, e medido
 * numa organização real (05–09/12) a transcrição era 57% do gasto de IA. E o
 * `openai/whisper-large-v3` que o degrau 3 pedia não está mais no catálogo da
 * OpenRouter: o degrau estava morto.
 *
 *  - **Modelo de transcrição dedicado** (padrão: `microsoft/mai-transcribe-2`,
 *    US$ 0,10 por hora, ~3,6x menos que o whisper-1):
 *    `openRouterSttProvider`, em `/audio/transcriptions` com corpo JSON
 *    `{ model, input_audio: { data, format }, language }` — o contrato da
 *    página do modelo e do SDK da OpenRouter (`stt.createTranscription`). A
 *    resposta traz `text` e `usage: { seconds, cost }`.
 *  - **Modelo de conversa que ouve áudio** (ex.: `google/gemini-2.5-flash-lite`
 *    por `TRANSCRIPTION_OPENROUTER_MODEL`): `openRouterAudioTranscriptionProvider`,
 *    em `/chat/completions` com a parte `input_audio`. `fetch` cru e não
 *    `generateText`: o caminho de chat do `@ai-sdk/openai` recusa `audio/ogg`
 *    antes de a chamada sair (#3382). A resposta de chat não traz duração.
 *
 * Nos dois, o ffmpeg converte o áudio antes de sair (wav no endpoint de
 * transcrição, o único formato que a documentação mostra; mp3 no chat) e MEDE a
 * duração, que é a base do débito por minuto na carteira (migration 1025). Se a
 * conversão falhar e o arquivo original já estiver num formato aceito, ele sai
 * como veio; se não estiver, a chamada falha e o worker usa a reserva.
 */
import { spawn } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  costCents,
  custoDeTranscricaoCents,
  custoDoAudioDeEntradaCents,
  type TokenUsage,
} from "@/lib/agent-engine/edge/llm/pricing";

import type { TranscriptionProvider } from "@/lib/messaging/media/transcription";
import { TranscriptionTooLargeError } from "@/lib/messaging/media/transcription";

/** Prazo do ffmpeg: sem ele um arquivo patológico prende o processo. */
const PRAZO_FFMPEG_MS = 30_000;

/** O que a conversão devolve: o áudio pronto para sair e a duração medida. */
export interface AudioConvertido {
  audio: Buffer;
  format: string;
  segundos: number | null;
}

export type ConversorDeAudio = (audio: Buffer, mime: string) => Promise<AudioConvertido>;

/** Lê a duração do stderr do ffmpeg: o último `time=` (o que saiu), senão o `Duration:` da entrada. */
export function duracaoDoStderr(stderr: string): number | null {
  const paraSegundos = (h: string, m: string, s: string) => Number(h) * 3600 + Number(m) * 60 + Number(s);
  const tempos = [...stderr.matchAll(/time=(\d+):(\d{2}):(\d{2}(?:\.\d+)?)/g)];
  const ultimo = tempos.at(-1);
  if (ultimo) {
    const v = paraSegundos(ultimo[1]!, ultimo[2]!, ultimo[3]!);
    if (Number.isFinite(v) && v > 0) return v;
  }
  const d = /Duration:\s*(\d+):(\d{2}):(\d{2}(?:\.\d+)?)/.exec(stderr);
  if (d) {
    const v = paraSegundos(d[1]!, d[2]!, d[3]!);
    if (Number.isFinite(v) && v > 0) return v;
  }
  return null;
}

/** Converte qualquer áudio que o ffmpeg leia para mono 16 kHz no formato pedido, medindo a duração. */
async function converterCom(audio: Buffer, formato: "mp3" | "wav"): Promise<AudioConvertido> {
  const codec = formato === "mp3" ? ["-c:a", "libmp3lame", "-b:a", "32k"] : ["-c:a", "pcm_s16le"];
  const dir = await mkdtemp(join(tmpdir(), "stt-or-"));
  try {
    await writeFile(join(dir, "in.bin"), audio);
    const stderr = await new Promise<string>((resolve, reject) => {
      const proc = spawn(
        "ffmpeg",
        [
          "-nostdin", "-y",
          "-protocol_whitelist", "file",
          "-i", "in.bin",
          "-vn", "-ac", "1", "-ar", "16000", ...codec,
          `out.${formato}`,
        ],
        { cwd: dir },
      );
      let err = "";
      const prazo = setTimeout(() => proc.kill("SIGKILL"), PRAZO_FFMPEG_MS);
      proc.stderr.on("data", (d) => {
        err += String(d);
      });
      proc.on("error", (e) => {
        clearTimeout(prazo);
        reject(new Error(`ffmpeg_spawn_failed: ${e.message}`));
      });
      proc.on("close", (code) => {
        clearTimeout(prazo);
        if (code === 0) resolve(err);
        else reject(new Error(`ffmpeg_exit_${code}`));
      });
    });
    const saida = await readFile(join(dir, `out.${formato}`));
    if (saida.byteLength === 0) throw new Error("ffmpeg_saida_vazia");
    return { audio: saida, format: formato, segundos: duracaoDoStderr(stderr) };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/** mp3 mono 16 kHz: o caminho de chat com áudio. */
export const converterParaMp3: ConversorDeAudio = (audio) => converterCom(audio, "mp3");
/** wav PCM mono 16 kHz: o endpoint de transcrição (o único formato que a documentação mostra). */
export const converterParaWav: ConversorDeAudio = (audio) => converterCom(audio, "wav");

/** Formatos que a OpenRouter aceita em `input_audio.format`, pelo MIME de origem. */
export function formatoAceito(mime: string): string | null {
  const base = mime.split(";")[0]!.trim().toLowerCase();
  if (base.includes("ogg")) return "ogg";
  if (base.includes("mpeg") || base.includes("mp3")) return "mp3";
  if (base.includes("wav")) return "wav";
  if (base.includes("flac")) return "flac";
  if (base.includes("aac")) return "aac";
  if (base.includes("mp4") || base.includes("m4a")) return "m4a";
  return null;
}

/**
 * O pedido de transcrição FIEL. Separado do prompt do degrau 4 (modelo de
 * conversa da organização) de propósito: aquele já está em produção e medido.
 */
export function promptDeTranscricaoFiel(languages: readonly string[]): string {
  const idioma =
    languages.length > 0
      ? ` Idioma esperado (ISO-639-1): ${languages.join(" ou ")}; transcreva nesse idioma.`
      : " Transcreva no idioma em que o áudio foi falado.";
  return (
    "Transcreva literalmente, palavra por palavra, o áudio anexado." +
    idioma +
    " Não traduza, não resuma, não corrija, não responda e não comente o conteúdo." +
    " Devolva somente o texto falado, sem rótulos, sem aspas e sem marcação de tempo." +
    " Se não houver fala, devolva uma resposta vazia."
  );
}

export interface CredsTranscricaoOpenRouterAudio {
  apiKey: string;
  /** Raiz da API (ex.: `https://openrouter.ai/api/v1`); `/chat/completions` é acrescentado. */
  baseUrl: string;
  model: string;
  languages?: readonly string[];
  headers?: Record<string, string> | undefined;
  maxAudioBytes?: number;
}

function numeroValido(v: unknown): number | null {
  return typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : null;
}

export function openRouterAudioTranscriptionProvider(
  creds: CredsTranscricaoOpenRouterAudio,
  fetchImpl: typeof fetch = fetch,
  converter: ConversorDeAudio = converterParaMp3,
): TranscriptionProvider {
  const base = creds.baseUrl.trim().replace(/\/+$/, "");
  const transcribeMedindo: NonNullable<TranscriptionProvider["transcribeMedindo"]> = async (audio, mime) => {
    if (creds.maxAudioBytes !== undefined && audio.byteLength > creds.maxAudioBytes) {
      throw new TranscriptionTooLargeError(creds.maxAudioBytes);
    }
    let pronto: AudioConvertido;
    try {
      pronto = await converter(audio, mime);
    } catch {
      const format = formatoAceito(mime);
      if (!format) throw new Error("transcription_audio_conversion_failed");
      pronto = { audio, format, segundos: null };
    }
    const res = await fetchImpl(`${base}/chat/completions`, {
      method: "POST",
      headers: {
        ...creds.headers,
        "Content-Type": "application/json",
        Authorization: `Bearer ${creds.apiKey}`,
      },
      body: JSON.stringify({
        model: creds.model,
        temperature: 0,
        usage: { include: true },
        messages: [
          {
            role: "user",
            content: [
              { type: "text", text: promptDeTranscricaoFiel(creds.languages ?? []) },
              { type: "input_audio", input_audio: { data: pronto.audio.toString("base64"), format: pronto.format } },
            ],
          },
        ],
      }),
    });
    if (!res.ok) throw new Error(`transcription_${res.status}`);
    const json = (await res.json()) as {
      choices?: { message?: { content?: unknown } }[];
      usage?: {
        prompt_tokens?: unknown;
        completion_tokens?: unknown;
        cost?: unknown;
        prompt_tokens_details?: { audio_tokens?: unknown; cached_tokens?: unknown };
      };
    };
    const conteudo = json.choices?.[0]?.message?.content;
    const texto = typeof conteudo === "string" ? conteudo.trim() : "";
    const temTokens = numeroValido(json.usage?.prompt_tokens) !== null;
    const uso: TokenUsage | null = temTokens
      ? {
          inputTokens: numeroValido(json.usage?.prompt_tokens) ?? 0,
          outputTokens: numeroValido(json.usage?.completion_tokens) ?? 0,
          cacheReadTokens: numeroValido(json.usage?.prompt_tokens_details?.cached_tokens) ?? 0,
          cacheWriteTokens: 0,
        }
      : null;
    // `usage.cost` é o total da chamada em USD, medido pela OpenRouter. Sem ele,
    // a tabela de preços: tokens pela tarifa do modelo e, quando a resposta diz
    // quantos tokens eram áudio, a tarifa de áudio para essa parcela. Sem custo
    // e sem tokens, o custo é desconhecido (null), nunca zero.
    const custoUsd = numeroValido(json.usage?.cost);
    const custoCents =
      custoUsd !== null && Number.isFinite(custoUsd * 100)
        ? custoUsd * 100
        : uso === null
          ? null
          : custoDoAudioDeEntradaCents(
              creds.model,
              uso,
              numeroValido(json.usage?.prompt_tokens_details?.audio_tokens) ?? 0,
            ) ?? costCents(creds.model, uso);
    return { texto, uso, custoCents, segundos: pronto.segundos };
  };
  return {
    transcribe: async (audio, mime) => (await transcribeMedindo(audio, mime)).texto,
    transcribeMedindo,
  };
}

/**
 * O modelo de TRANSCRIÇÃO dedicado (`microsoft/mai-transcribe-2` por padrão)
 * em `/audio/transcriptions` da OpenRouter, com corpo JSON:
 * `{ model, input_audio: { data, format }, language }`. Resposta: `text` e
 * `usage: { seconds, cost }`.
 *
 * Custo: `usage.cost` (USD, medido pela OpenRouter); sem ele, a tarifa por
 * minuto da tabela (`custoDeTranscricaoCents`) pela duração — a de
 * `usage.seconds`, senão a medida na conversão. Sem tarifa nem custo, null.
 */
export function openRouterSttProvider(
  creds: CredsTranscricaoOpenRouterAudio,
  fetchImpl: typeof fetch = fetch,
  converter: ConversorDeAudio = converterParaWav,
): TranscriptionProvider {
  const base = creds.baseUrl.trim().replace(/\/+$/, "");
  const transcribeMedindo: NonNullable<TranscriptionProvider["transcribeMedindo"]> = async (audio, mime) => {
    if (creds.maxAudioBytes !== undefined && audio.byteLength > creds.maxAudioBytes) {
      throw new TranscriptionTooLargeError(creds.maxAudioBytes);
    }
    let pronto: AudioConvertido;
    try {
      pronto = await converter(audio, mime);
    } catch {
      const format = formatoAceito(mime);
      if (!format) throw new Error("transcription_audio_conversion_failed");
      pronto = { audio, format, segundos: null };
    }
    // O campo é UM idioma; com vários no `.env`, vai o primeiro (o mesmo que
    // `camposDeIdioma` faz para o whisper-1). Vazio = o serviço detecta.
    const idioma = (creds.languages ?? [])[0];
    const res = await fetchImpl(`${base}/audio/transcriptions`, {
      method: "POST",
      headers: {
        ...creds.headers,
        "Content-Type": "application/json",
        Authorization: `Bearer ${creds.apiKey}`,
      },
      body: JSON.stringify({
        model: creds.model,
        input_audio: { data: pronto.audio.toString("base64"), format: pronto.format },
        ...(idioma ? { language: idioma } : {}),
      }),
    });
    if (!res.ok) throw new Error(`transcription_${res.status}`);
    const json = (await res.json()) as { text?: unknown; usage?: { seconds?: unknown; cost?: unknown } };
    const texto = typeof json.text === "string" ? json.text.trim() : "";
    const informados = numeroValido(json.usage?.seconds);
    const segundos = informados !== null && informados > 0 ? informados : pronto.segundos;
    const custoUsd = numeroValido(json.usage?.cost);
    const custoCents =
      custoUsd !== null && Number.isFinite(custoUsd * 100)
        ? custoUsd * 100
        : segundos !== null
          ? custoDeTranscricaoCents(creds.model, segundos)
          : null;
    return { texto, uso: null, custoCents, segundos };
  };
  return {
    transcribe: async (audio, mime) => (await transcribeMedindo(audio, mime)).texto,
    transcribeMedindo,
  };
}
