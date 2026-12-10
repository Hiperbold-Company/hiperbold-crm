/**
 * DE ONDE VEM QUEM OUVE O ÁUDIO DO CLIENTE (#2171).
 *
 * O worker de derivação resolvia a transcrição por uma árvore de `if` que só
 * conhecia a OpenAI: sem chave OpenAI em lugar nenhum, o áudio não era
 * transcrito — mesmo para uma organização cujo MODELO DE CONVERSA já entende
 * áudio (Gemini com a chave do Google validada no painel). E o desfecho era
 * mudo: `media_derived_status` ficava nulo, o drain esperava o teto de 8
 * minutos e o turno rodava com a mensagem vazia.
 *
 * Este módulo é a ESCADA, no formato de `lib/ai/embeddings/chave.ts`: degraus
 * do mais específico ao mais genérico, cada um com a razão escrita, e um
 * `null` legítimo no fim que o chamador grava como `failed` + motivo — nunca
 * silêncio, nunca nulo.
 *
 *  0. **ElevenLabs Scribe escolhido pela organização** — a única escolha que o
 *     painel oferece neste ponto (menu de `transcricao_de_audio` em
 *     `lib/ai/pontos/registro.ts`; o outro item é "Automático", a escada daqui
 *     para baixo). Vem antes de tudo porque é escolha EXPLÍCITA de quem
 *     administra a organização, para ESTE ponto. Sem chave do ElevenLabs
 *     utilizável o degrau não existe e a escada segue — nunca um áudio mudo
 *     por causa de uma escolha que não pode ser cumprida.
 *  1. **Serviço de transcrição da instalação** (`TRANSCRIPTION_API_KEY`) — a
 *     escolha EXPLÍCITA de transcrição do `.env`. Ignorá-la em silêncio para
 *     falar com o modelo de conversa seria trocar o fornecedor de quem já
 *     transcreve por outro, sem avisar (a mesma cautela do degrau 5 da escada
 *     de embedding, que protege quem já pagava por um provedor).
 *  2. **Padrão OpenAI-compatível** — a chave OpenAI resolvida como sempre
 *     (credencial da organização, senão a da instalação), com `whisper-1` ou
 *     `TRANSCRIPTION_MODEL`. Vem ANTES do modelo da organização pelo motivo
 *     escrito em `lib/ai/embeddings/chave.ts` (degraus 5 e 7): quem já
 *     transcrevia pela OpenAI não troca de fornecedor — nem de conta que paga —
 *     numa atualização. Vale para nota de voz e para a trilha de áudio do
 *     vídeo, que usa o mesmo transcriber.
 *     **Exceção de 09/12/2026, só para a chave da INSTALAÇÃO:** quando a chave
 *     OpenAI é a da instalação (`OPENAI_API_KEY`, não credencial da
 *     organização), a instalação tem `OPENROUTER_API_KEY` e não configurou
 *     `TRANSCRIPTION_MODEL` nem `TRANSCRIPTION_BASE_URL`, o degrau 2b vem antes
 *     e o `whisper-1` vira a RESERVA dele. A conta que paga é a mesma (a do
 *     dono da instalação), então a cautela "não trocar o fornecedor de quem
 *     paga" não se aplica, e o `microsoft/mai-transcribe-2` na OpenRouter
 *     custa US$ 0,10 por hora contra US$ 0,36 do whisper-1 (medido: a
 *     transcrição era 57% do gasto de IA de uma organização real). Credencial
 *     OpenAI da própria organização segue no degrau 2, intocada.
 *  2b. **OpenRouter da instalação** (`openrouter_da_instalacao`) — o modelo de
 *     `TRANSCRIPTION_OPENROUTER_MODEL` (padrão `microsoft/mai-transcribe-2`,
 *     modelo de transcrição dedicado, em `/audio/transcriptions`; um modelo de
 *     conversa com áudio, como `google/gemini-2.5-flash-lite`, vai por
 *     `/chat/completions` — ver `transcription-openrouter-audio.ts`), com a
 *     `OPENROUTER_API_KEY`. Se houver `OPENAI_API_KEY`, a decisão leva o
 *     `whisper-1` como `reserva`, que o worker usa quando a OpenRouter falha.
 *  3. **Provedor de conversa OpenRouter** (#3382) — a própria OpenRouter
 *     transcreve, com a MESMA chave e o MESMO endpoint da conversa. Existe
 *     porque o degrau 4 nunca funcionou para ela: o caminho de chat do
 *     `@ai-sdk/openai` recusa a parte `audio/ogg` ANTES de a chamada sair
 *     (`audio content parts with media type audio/ogg functionality not
 *     supported`), então numa instalação só-OpenRouter TODA nota de voz
 *     terminava `failed`. Até 09/12/2026 ia para `/audio/transcriptions` com
 *     `openai/whisper-large-v3`, id que não está no catálogo da OpenRouter (o
 *     degrau estava morto); hoje usa o mesmo transcriber do degrau 2b, com o
 *     modelo de `TRANSCRIPTION_OPENROUTER_MODEL`. Vem ANTES do modelo de conversa:
 *     depois dele, o degrau 4 só responde para quem conversa com um provedor
 *     que de fato aceita áudio na entrada (Gemini, modelo OpenAI de áudio).
 *  4. **Modelo de conversa da organização, quando declarar `audio`** — paga
 *     com a mesma credencial BYOK da conversa, que a organização já validou.
 *     É o degrau da #2171: a organização SEM chave OpenAI passa a ouvir o
 *     áudio. `transcreveAudio` é o registro de capacidades (`capabilities.ts`).
 *  5. **Nada** — resposta legítima, com o motivo. É o que o item 2 da issue
 *     pede: hoje "ninguém tentou" e "tentou e não deu" são o mesmo nulo.
 *
 * ── Quem ANUNCIA esta escada (#2190) ────────────────────────────────────────
 *
 * A tela de Provedores precisa dizer o MESMO que aqui se decide — e não
 * dizia: o registro fixava `provider: "openai"` / `modelId: "whisper-1"` no
 * ponto, então a organização da #2190 (Gemini, sem conta OpenAI, transcrevendo
 * pelo próprio modelo de conversa) via `whisper-1` na tela, ao lado de um texto
 * dizendo que "exige uma chave desse serviço". Dois caminhos anunciados para um
 * mesmo áudio.
 *
 * Por isso cada degrau devolve, junto do transcriber, o `anuncio` — provider e
 * modelo daquele degrau. A rota do painel roda esta escada e entrega a decisão
 * ao resolvedor (`lib/ai/pontos/resolver.ts`), que é quem fala com o operador:
 * UM lugar decide, os dois lados leem o mesmo lugar, e a régua em
 * `tests/unit/a-tela-e-o-motor-concordam-sobre-imagem.test.ts` compara os dois.
 *
 * Os knobs TRANSCRIPTION_* são lidos pela régua `env` de `lib/env.ts`, nunca
 * pelo `process.env` cru (#855/#964): a guarda de destino do worker
 * (`workers/media-derive-worker.ts`) lê `env.TRANSCRIPTION_BASE_URL`, e duas
 * réguas para o mesmo knob divergem caladas. Teste que precisa variar esses
 * knobs mocka `@/lib/env` (ver `tests/unit/midia-base-url-do-binding.test.ts`).
 */
import { generateText } from "ai";

import { transcreveAudio } from "@/lib/agent-engine/edge/llm/capabilities";
import {
  OPENROUTER_ENDPOINT,
  cabecalhosDeAtribuicaoOpenRouter,
  createDefaultRegistry,
  fetchDoProvedor,
} from "@/lib/agent-engine/edge/llm/providers";
import { env } from "@/lib/env";

import type { TranscriptionProvider } from "@/lib/messaging/media/transcription";
import { elevenLabsTranscriptionProvider } from "@/lib/messaging/media/transcription-elevenlabs";
import {
  openRouterAudioTranscriptionProvider,
  openRouterSttProvider,
} from "@/lib/messaging/media/transcription-openrouter-audio";
import {
  apiTranscriptionProvider,
  idiomasDaTranscricao,
  modeloDeTranscricaoEmVigor,
  type ORIGENS_DA_TRANSCRICAO_POR_SERVICO,
} from "@/lib/messaging/media/transcription";

export type OrigemDaTranscricao =
  | (typeof ORIGENS_DA_TRANSCRICAO_POR_SERVICO)[number]
  | "openrouter_da_instalacao"
  | "modelo_da_organizacao"
  | "nada";

/** O que o degrau escolhido RODA — e o que a tela pode anunciar. */
export interface AnuncioDaTranscricao {
  /**
   * Provedor/protocolo do degrau. `"openai"` nos degraus 1 e 2 é PROTOCOLO
   * (`/v1/audio/transcriptions`), não a empresa: o degrau 1 aceita outro
   * serviço compatível via `TRANSCRIPTION_BASE_URL`.
   */
  provider: string;
  /**
   * `null` SÓ no degrau `nada`: não há o que anunciar, e a tela diz "—" em vez
   * de prometer um caminho que ninguém vai usar.
   */
  modelId: string | null;
}

/**
 * O porquê de cada desfecho da escada, em frase FIXA. A tela de Provedores
 * mostra este motivo traduzido por `t()`, que casa a frase inteira e não
 * interpola — por isso o modelo não entra no texto (#2205): na tela ele já
 * aparece ao lado, e no worker o log carrega a organização. Toda frase daqui
 * precisa de tradução: `tests/unit/i18n-provedores-e-pontos.test.ts` cobra.
 */
export const MOTIVOS_DA_TRANSCRICAO = {
  elevenlabsEscolhido:
    "a organização escolheu o ElevenLabs (Scribe) para ouvir os áudios, com a chave do ElevenLabs dela",
  servicoDaInstalacao:
    "o serviço de transcrição configurado nesta instalação (TRANSCRIPTION_API_KEY) é o que ouve os áudios",
  chaveOpenai: "a chave OpenAI desta organização ou instalação usa o padrão de transcrição de sempre",
  openrouterDaInstalacao:
    "a chave OpenRouter desta instalação transcreve com um modelo de transcrição mais barato; a chave OpenAI da instalação fica de reserva",
  modeloDaOrganizacao:
    "o modelo de conversa da organização declara a capacidade audio e transcreve com a própria chave",
  openrouterDaConversa:
    "o provedor de conversa desta organização é a OpenRouter, que transcreve na própria API com a mesma chave",
  semModeloDeConversa:
    "não consegui resolver o modelo de conversa desta organização e não há chave OpenAI para transcrever",
  modeloSemAudio:
    "o modelo de conversa da organização não declara a capacidade audio, e não há chave OpenAI para o serviço de transcrição",
  ninguem: "não há chave OpenAI nem modelo de conversa com capacidade audio nesta organização",
} as const;

/**
 * O modelo que ouve o áudio na OpenRouter (degraus 2b e 3), no formato
 * `familia/modelo` do catálogo dela. `microsoft/mai-transcribe-2` é modelo de
 * transcrição dedicado (US$ 0,10 por hora, provedor Azure), servido em
 * `/audio/transcriptions`; por isso não aparece em `/api/v1/models`, que lista
 * só modelos de conversa. O id anterior, `openai/whisper-large-v3`, não está
 * mais no catálogo da OpenRouter.
 *
 * `TRANSCRIPTION_MODEL` NÃO vale aqui: é o knob do serviço da instalação
 * (degrau 1), escrito para outro serviço. O knob deste degrau é
 * `TRANSCRIPTION_OPENROUTER_MODEL`.
 */
export const MODELO_DE_TRANSCRICAO_OPENROUTER_PADRAO = "microsoft/mai-transcribe-2";

/** O modelo em vigor: o de `TRANSCRIPTION_OPENROUTER_MODEL`, senão o padrão. */
export function modeloDeTranscricaoOpenRouter(): string {
  return (env.TRANSCRIPTION_OPENROUTER_MODEL ?? "").trim() || MODELO_DE_TRANSCRICAO_OPENROUTER_PADRAO;
}

/** Teto do áudio enviado à OpenRouter: 25 MB. O teto global do Storage continua 50 MiB. */
export const LIMITE_MULTIPART_OPENROUTER_BYTES = 25_000_000;

/**
 * O transcriber que ouve o áudio na OpenRouter, com a chave e o endpoint dados.
 * O protocolo segue o modelo: um modelo de CONVERSA que declara `audio` no
 * registro de capacidades (ex.: `google/gemini-2.5-flash-lite`) vai por
 * `/chat/completions`; qualquer outro (o padrão, `microsoft/mai-transcribe-2`)
 * é tratado como modelo de transcrição e vai por `/audio/transcriptions`.
 */
function transcricaoPelaOpenRouter(
  apiKey: string,
  endpoint: string,
  idiomas: readonly string[],
): TranscriptionProvider {
  const modelo = modeloDeTranscricaoOpenRouter();
  const provedor = transcreveAudio("openrouter", modelo)
    ? openRouterAudioTranscriptionProvider
    : openRouterSttProvider;
  return provedor(
    {
      apiKey,
      baseUrl: endpoint,
      model: modelo,
      languages: idiomas,
      // Opcional na OpenRouter e só de atribuição: os valores saem da
      // INSTALAÇÃO, nunca literais aqui (`providers.ts` é quem os lê).
      headers: cabecalhosDeAtribuicaoOpenRouter(),
      maxAudioBytes: LIMITE_MULTIPART_OPENROUTER_BYTES,
    },
    fetchDoProvedor(endpoint),
  );
}

/** O modelo de CONVERSA da organização, já resolvido pelo worker. */
export interface ConversaDaOrganizacao {
  provider: string;
  apiKey: string | null;
  modelId: string | null;
  baseUrl?: string | null;
}

export interface DecisaoDeTranscricao {
  origem: OrigemDaTranscricao;
  /** `null` SÓ no degrau "nada" — e aí `motivo` diz por quê. */
  transcriber: TranscriptionProvider | null;
  /**
   * Razoamento em PT-BR, pronto para `metadata.media_derived_motivo`. Sem ele
   * o operador vê `failed` e não sabe o que fazer a seguir.
   */
  motivo: string;
  /** O anúncio fiel do degrau escolhido — a tela repassa ao resolvedor. */
  anuncio: AnuncioDaTranscricao;
  /**
   * Quem transcreve quando o `transcriber` LANÇA (só no degrau 2b: o
   * `whisper-1` com a chave OpenAI da instalação). Separado, e não embutido no
   * transcriber, para o worker gravar cada chamada na própria linha de
   * `llm_calls`, com o modelo e o custo de quem de fato respondeu.
   */
  reserva?: {
    origem: OrigemDaTranscricao;
    transcriber: TranscriptionProvider;
    anuncio: AnuncioDaTranscricao;
  } | null;
}


/**
 * O pedido ao modelo de conversa. Um PROVEDOR DE TRANSCRIÇÃO como os outros:
 * mesma interface `TranscriptionProvider`, só que o backend é o modelo da
 * organização em vez de `/v1/audio/transcriptions`.
 *
 * O texto pede SÓ a transcrição porque a derivação é camada universal: o
 * derivado vira `media_derived_text` e qualquer modelo de chat lê depois. Um
 * resumo ou uma resposta aqui contaminaria o turno.
 */
function promptDeTranscricao(languages: readonly string[]): string {
  const idioma =
    languages.length > 0
      ? ` O áudio está em ${languages.join(" ou ")} — transcreva nesse idioma.`
      : "";
  return `Transcreva o áudio anexado. Devolva somente o que foi falado, sem comentários, sem rótulos e sem aspas.${idioma}`;
}

export function transcricaoPeloModelo(modelo: {
  provider: string;
  modelId: string;
  apiKey: string;
  baseUrl?: string | null;
  languages?: readonly string[];
}): TranscriptionProvider {
  const registry = createDefaultRegistry();
  // É uma chamada de LLM cobrada por token, não um serviço de transcrição: o
  // uso volta junto do texto para o worker gravar tokens e custo.
  const transcribeMedindo: NonNullable<TranscriptionProvider["transcribeMedindo"]> = async (audio, mime) => {
    const factory = registry[modelo.provider];
    if (!factory) {
      // Mesma recusa do resto da cadeia: provedor sem fábrica não transcreve,
      // e a exceção vira `failed` + motivo no worker em vez de texto vazio.
      throw new Error(`transcription_provider_unavailable: ${modelo.provider}`);
    }
    const res = await generateText({
      model: factory(modelo.apiKey, modelo.modelId, modelo.baseUrl ?? undefined),
      messages: [
        {
          role: "user",
          content: [
            { type: "file", data: audio, mediaType: mime.split(";")[0]!.trim() },
            { type: "text", text: promptDeTranscricao(modelo.languages ?? []) },
          ],
        },
      ],
    });
    return {
      texto: (res.text ?? "").trim(),
      uso: {
        inputTokens: res.usage.inputTokens ?? 0,
        outputTokens: res.usage.outputTokens ?? 0,
        cacheReadTokens: res.usage.inputTokenDetails.cacheReadTokens ?? 0,
        cacheWriteTokens: res.usage.inputTokenDetails.cacheWriteTokens ?? 0,
      },
    };
  };
  return {
    transcribe: async (audio, mime) => (await transcribeMedindo(audio, mime)).texto,
    transcribeMedindo,
  };
}

/**
 * A escada. `chaveOpenai` é um DEGRAU com thunk: só é consultado quando o
 * serviço de transcrição da instalação não vale.
 */
export async function decidirTranscricao(entrada: {
  conversa?: ConversaDaOrganizacao | null;
  idiomas?: readonly string[];
  chaveOpenai?: () => Promise<string | null>;
  /**
   * Degrau 0. Thunk como `chaveOpenai`: só quem tem o binding do ponto sabe se a
   * organização escolheu o Scribe, e a credencial só é LIDA nesse caso. `null` =
   * não escolheu, ou escolheu sem chave utilizável.
   */
  elevenlabsEscolhido?: () => Promise<{ apiKey: string; modelId: string } | null>;
  /**
   * De quem é a chave que `chaveOpenai` acabou de entregar. `true` = a
   * `OPENAI_API_KEY` da instalação; só aí o degrau 2b pode vir antes. Ausente =
   * credencial da organização (o comportamento de antes, sem degrau 2b).
   */
  chaveOpenaiEhDaInstalacao?: () => boolean;
  /** Degrau 2b: a `OPENROUTER_API_KEY` da instalação. Só lida quando o degrau pode valer. */
  openrouterDaInstalacao?: () => Promise<string | null>;
}): Promise<DecisaoDeTranscricao> {
  const idiomas = entrada.idiomas ?? idiomasDaTranscricao(env.TRANSCRIPTION_LANGUAGES);

  // 0 · ElevenLabs Scribe escolhido no painel — escolha explícita para o ponto.
  const scribe = entrada.elevenlabsEscolhido ? await entrada.elevenlabsEscolhido() : null;
  if (scribe) {
    return {
      origem: "elevenlabs_escolhido",
      transcriber: elevenLabsTranscriptionProvider({ apiKey: scribe.apiKey, model: scribe.modelId }),
      motivo: MOTIVOS_DA_TRANSCRICAO.elevenlabsEscolhido,
      anuncio: { provider: "elevenlabs", modelId: scribe.modelId },
    };
  }

  // 1 · Serviço de transcrição da instalação — escolha explícita.
  const servico = env.TRANSCRIPTION_API_KEY;
  if (servico) {
    // Com a chave do serviço na mão, `modeloDeTranscricaoEmVigor` devolve
    // exatamente o modelo que o transcriber abaixo vai mandar: o de
    // `TRANSCRIPTION_MODEL`, ou `whisper-1` quando vazio.
    const modelo = modeloDeTranscricaoEmVigor({
      model: env.TRANSCRIPTION_MODEL,
      apiKey: servico,
      baseUrl: env.TRANSCRIPTION_BASE_URL,
    });
    return {
      origem: "servico_da_instalacao",
      transcriber: apiTranscriptionProvider({
        apiKey: servico,
        baseUrl: env.TRANSCRIPTION_BASE_URL || undefined,
        model: env.TRANSCRIPTION_MODEL || undefined,
        languages: idiomas,
      }),
      motivo: MOTIVOS_DA_TRANSCRICAO.servicoDaInstalacao,
      anuncio: { provider: "openai", modelId: modelo },
    };
  }

  // 2 · Padrão OpenAI-compatível — o degrau de sempre, antes do modelo da
  //     organização para ninguém trocar de fornecedor numa atualização.
  const chaveOpenai = entrada.chaveOpenai ? await entrada.chaveOpenai() : null;
  const degrauOpenai = (apiKey: string) => {
    const modelo = modeloDeTranscricaoEmVigor({
      model: env.TRANSCRIPTION_MODEL,
      apiKey: env.TRANSCRIPTION_API_KEY,
      baseUrl: env.TRANSCRIPTION_BASE_URL,
    });
    return {
      origem: "padrao_openai_compativel" as const,
      transcriber: apiTranscriptionProvider({
        apiKey,
        model: modelo,
        languages: idiomas,
      }),
      motivo: MOTIVOS_DA_TRANSCRICAO.chaveOpenai,
      anuncio: { provider: "openai", modelId: modelo },
    };
  };
  const chaveOpenaiDaInstalacao = chaveOpenai !== null && (entrada.chaveOpenaiEhDaInstalacao?.() ?? false);
  // A credencial OpenAI da PRÓPRIA organização: o degrau 2 de sempre, intocado.
  if (chaveOpenai && !chaveOpenaiDaInstalacao) return degrauOpenai(chaveOpenai);

  // 2b · OpenRouter da instalação, antes do whisper-1 da instalação — só sem
  //      configuração explícita de transcrição no `.env` (MODEL ou BASE_URL;
  //      LANGUAGES não conta, e o degrau o respeita no prompt).
  const configExplicita =
    (env.TRANSCRIPTION_MODEL ?? "").trim() !== "" || (env.TRANSCRIPTION_BASE_URL ?? "").trim() !== "";
  const chaveOpenrouter =
    !configExplicita && entrada.openrouterDaInstalacao
      ? ((await entrada.openrouterDaInstalacao()) ?? "").trim()
      : "";
  if (chaveOpenrouter) {
    const reserva = chaveOpenai ? degrauOpenai(chaveOpenai) : null;
    return {
      origem: "openrouter_da_instalacao",
      // Sempre o endpoint da INSTALAÇÃO: a chave dela nunca vai para um
      // endereço que uma organização escolheu.
      transcriber: transcricaoPelaOpenRouter(chaveOpenrouter, OPENROUTER_ENDPOINT, idiomas),
      motivo: MOTIVOS_DA_TRANSCRICAO.openrouterDaInstalacao,
      anuncio: { provider: "openrouter", modelId: modeloDeTranscricaoOpenRouter() },
      reserva: reserva
        ? { origem: reserva.origem, transcriber: reserva.transcriber, anuncio: reserva.anuncio }
        : null,
    };
  }

  // A OPENAI_API_KEY da instalação sem OpenRouter (ou com configuração explícita).
  if (chaveOpenai) return degrauOpenai(chaveOpenai);

  // 3 · Provedor de conversa OpenRouter — a própria OpenRouter transcreve, na
  //     MESMA conta e no MESMO endpoint da conversa (#3382). ANTES do degrau 4
  //     de propósito: o caminho de chat do `@ai-sdk/openai` recusa a parte
  //     `audio/ogg` antes de a chamada sair, então quem conversa pela
  //     OpenRouter nunca chegou a usar o modelo de conversa para áudio — era
  //     `failed` em toda nota de voz. O transcriber é o do degrau 2b, que fala
  //     com `/chat/completions` por `fetch` cru, com a chave da conversa.
  const conversa = entrada.conversa;
  if (conversa?.apiKey && (conversa.provider ?? "").toLowerCase() === "openrouter") {
    const endpoint = conversa.baseUrl || OPENROUTER_ENDPOINT;
    return {
      origem: "padrao_openrouter",
      transcriber: transcricaoPelaOpenRouter(conversa.apiKey, endpoint, idiomas),
      motivo: MOTIVOS_DA_TRANSCRICAO.openrouterDaConversa,
      // É ESTE anúncio — e não `whisper-1` — que a tela mostra: o provedor é
      // o da conversa, e o modelo é o que ouve o áudio lá.
      anuncio: { provider: "openrouter", modelId: modeloDeTranscricaoOpenRouter() },
    };
  }

  // 4 · Modelo de conversa da organização que declara a capacidade `audio`.
  if (
    conversa?.apiKey &&
    conversa.modelId &&
    transcreveAudio(conversa.provider, conversa.modelId)
  ) {
    return {
      origem: "modelo_da_organizacao",
      transcriber: transcricaoPeloModelo({
        provider: conversa.provider,
        modelId: conversa.modelId,
        apiKey: conversa.apiKey,
        baseUrl: conversa.baseUrl ?? null,
        languages: idiomas,
      }),
      motivo: MOTIVOS_DA_TRANSCRICAO.modeloDaOrganizacao,
      // É ESTE anúncio — e não `whisper-1` — que a tela precisa mostrar quando
      // a organização não tem chave OpenAI (#2190).
      anuncio: { provider: conversa.provider, modelId: conversa.modelId },
    };
  }

  // 5 · Nada — e o motivo é do caso, não um "deu erro" genérico.
  const motivo = !conversa
    ? MOTIVOS_DA_TRANSCRICAO.semModeloDeConversa
    : conversa.modelId && !transcreveAudio(conversa.provider, conversa.modelId)
      ? MOTIVOS_DA_TRANSCRICAO.modeloSemAudio
      : MOTIVOS_DA_TRANSCRICAO.ninguem;
  return {
    origem: "nada",
    transcriber: null,
    motivo,
    // Sem quem transcreva não há modelo a anunciar: `modelId: null` é o que a
    // tela desenha como "—", ao lado do motivo. O `provider` repete o da
    // conversa (vazio quando ela não veio) só como etiqueta: o cartão de um
    // ponto fixo não o mostra nem o deixa editar, e ninguém chama esse
    // provedor para transcrever — anunciar um MODELO aqui é que recriaria, na
    // tela, a mentira que a #2190 veio matar.
    anuncio: { provider: conversa?.provider ?? "", modelId: null },
  };
}
