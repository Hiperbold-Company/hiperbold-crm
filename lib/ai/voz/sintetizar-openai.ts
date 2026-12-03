/**
 * Síntese de uma frase curta com uma voz da OpenAI, para a PRÉVIA das vozes da
 * ligação (`app/api/v1/ai/voz/preview-realtime/route.ts`). A ligação em si usa
 * a API Realtime, não este endpoint — por isso a voz pode soar um pouco
 * diferente na ligação.
 *
 * Endpoint: `POST https://api.openai.com/v1/audio/speech`. Segundo a referência
 * da OpenAI, aceita as vozes alloy, ash, ballad, coral, echo, fable, onyx,
 * nova, sage, shimmer, verse, marin e cedar; o guia restringe `tts-1`/`tts-1-hd`
 * a um conjunto menor (sem ballad, verse, marin e cedar), por isso o modelo é o
 * `gpt-4o-mini-tts`.
 *
 * ⚠️ A OpenAI anuncia o desligamento dos modelos desse endpoint em 06/01/2027.
 * Este arquivo é o ÚNICO ponto que fala com ele: trocar de provedor ou de
 * modelo é mexer só aqui.
 */
import { ErroDoProvedorDeVoz } from "./erro-do-provedor";

export const MODELO_DA_PREVIA_OPENAI = "gpt-4o-mini-tts";

export interface SintetizarVozOpenAiInput {
  apiKey: string;
  voz: string;
  texto: string;
}

export interface SintetizarVozOpenAiResultado {
  audio: Buffer;
  mimeType: string;
  caracteres: number;
}

/**
 * O motivo da recusa, quando o provedor diz qual — sem nunca carregar a chave:
 * a OpenAI ecoa um pedaço mascarado dela no erro de chave inválida, e esse
 * caso (401) não devolve texto nenhum.
 */
function motivoDaRecusa(status: number, corpo: string): string | null {
  if (status === 401 || status === 403) return null;
  try {
    const json = JSON.parse(corpo) as { error?: { message?: unknown } };
    const msg = json.error?.message;
    if (typeof msg === "string" && msg.trim() !== "") {
      return msg.replace(/sk-[A-Za-z0-9_*.-]+/g, "[chave]").trim().slice(0, 300);
    }
  } catch {
    // Corpo não-JSON: sem motivo legível.
  }
  return null;
}

export async function sintetizarVozOpenAi(
  input: SintetizarVozOpenAiInput,
  fetchImpl: typeof fetch = fetch,
): Promise<SintetizarVozOpenAiResultado> {
  const res = await fetchImpl("https://api.openai.com/v1/audio/speech", {
    method: "POST",
    headers: {
      authorization: `Bearer ${input.apiKey}`,
      "content-type": "application/json",
    },
    body: JSON.stringify({
      model: MODELO_DA_PREVIA_OPENAI,
      voice: input.voz,
      input: input.texto,
      response_format: "mp3",
    }),
    signal: AbortSignal.timeout(20_000),
  });
  if (!res.ok) {
    const corpo = await res.text().catch(() => "");
    throw new ErroDoProvedorDeVoz(res.status, motivoDaRecusa(res.status, corpo));
  }
  const audio = Buffer.from(await res.arrayBuffer());
  return { audio, mimeType: "audio/mpeg", caracteres: input.texto.length };
}
