/**
 * workers/voice-agent/audioSocketBridge.ts
 *
 * Ponte de áudio via Asterisk AudioSocket (TCP), não RTP/externalMedia.
 *
 * Por quê: testado ao vivo (madrugada de 28/08) — um único OU dois canais
 * externalMedia numa bridge ARI "mixing" recebem nosso áudio de volta
 * corretamente (confirmado por captura: payload real chega no Asterisk),
 * mas o Asterisk NUNCA relay isso pra ponta PJSIP — só manda silêncio
 * (0xff cru) pro trunk, em todas as variações tentadas (1 canal, 2 canais,
 * canais com portas únicas, marker bit RTP). É limitação conhecida do
 * chan_rtp/externalMedia + bridge de mixing do Asterisk pra esse padrão de
 * uso, não bug nosso — confirmado por pesquisa na comunidade Asterisk.
 *
 * AudioSocket evita o problema por completo: o Asterisk CONECTA em nós via
 * TCP simples (AudioSocket() no dialplan, não ARI/Stasis) e o áudio flui
 * DIRETO no path do canal, sem bridge-mixing nenhum no meio. Formato é
 * SLIN16 (PCM 16-bit, 8kHz) — convertido daqui pra μ-law e vice-versa
 * (lib/voip/ulaw.ts), porque a sessão OpenAI já está provada funcionando
 * com audio/pcmu.
 *
 * Framing (protocolo AudioSocket): 1 byte tipo + 2 bytes tamanho (BE) +
 * payload.
 *   0x01 UUID     — primeira mensagem, 16 bytes binários
 *   0x10 ÁUDIO     — PCM16 8kHz mono, tipicamente 320 bytes (20ms)
 *   0x00 HANGUP    — Asterisk avisando que a chamada terminou
 */

import WebSocket from "ws";
import type { Socket } from "node:net";
import { pcm16ToUlaw, ulawToPcm16 } from "@/lib/voip/ulaw";
import { MOTIVO_LIMITE_DE_DURACAO } from "@/lib/ai/voz/limites-da-voz";
import { somarUsoDaResposta, usoVazio, type UsoDaSessao } from "./uso-da-sessao";
import { esperaDaVez } from "./espera-da-vez";
// Só TIPO: a ponte não importa o módulo da agenda em runtime. Quem monta as
// cinco operações (com o handler de verdade) é o worker — ver
// `agenda-da-voz.ts` e o comentário de `AudioSocketCallContext.agenda`.
import type { AgendaDaVoz, PreparoDaVoz } from "./agenda-da-voz";
import { resumoFoiLido, type HorarioDoResumo } from "./resumo-foi-lido";

// Fallback só pra quem ainda não configurou nada na aba Voz do agente
// (config.voice_model) -- normalmente this.ctx.voiceModel já vem preenchido
// pelo worker, que lê do agente antes de instanciar esta classe.
// `??` NÃO serve aqui: o `.env.example` entrega `OPENAI_REALTIME_MODEL=` VAZIA,
// e quem copia o exemplo receberia a string vazia no lugar do padrão — o nome
// do modelo iria vazio para a API. Vazio (ou só espaço) conta como ausente,
// mesma regra de `graphVersion()` em lib/graph-version.ts.
const REALTIME_MODEL_FALLBACK = process.env.OPENAI_REALTIME_MODEL?.trim() || "gpt-realtime";

// Quanto esperar antes de responder (ver ./espera-da-vez.ts). Padrão "low".
const ESPERA_DA_VEZ = esperaDaVez(process.env.VOICE_VAD_EAGERNESS);

const FRAME_TYPE = { HANGUP: 0x00, UUID: 0x01, DTMF: 0x03, AUDIO: 0x10 } as const;

/**
 * Sem isto a ligação só termina quando o CLIENTE desliga — a IA nunca
 * desliga sozinha, mesmo tendo se despedido (ouvido ao vivo: a chamada
 * ficava pendurada em silêncio até o cliente encerrar do lado dele). O
 * modelo chama esta function DEPOIS de dizer a despedida; o áudio da
 * resposta ainda é tocado até o fim — só então a ligação é encerrada (ver
 * `pumpOutboundQueue`, que drena a fila pendente antes de fechar o socket).
 */
const ENCERRAR_CHAMADA_TOOL_NAME = "encerrar_chamada";
const CONSULTAR_CONHECIMENTO_TOOL_NAME = "consultar_conhecimento";

/**
 * A AGENDA NA LIGAÇÃO (#4221) — os nomes são os que o modelo vê, e são de
 * propósito diferentes dos do MCP do texto (`crm_*`): quem atende ao telefone
 * não escolhe entre 40 ferramentas, escolhe entre cinco, e o nome tem de caber
 * na boca de quem fala. A escrita é em DOIS PASSOS (`preparar_` → `confirmar_`)
 * para que nada seja gravado antes de a pessoa ouvir o resumo e dizer sim.
 */
const LISTAR_TIPOS_TOOL_NAME = "listar_tipos_de_atendimento";
const ACHAR_HORARIO_TOOL_NAME = "achar_horario_livre";
const LISTAR_COMPROMISSOS_TOOL_NAME = "listar_compromissos";
const PREPARAR_AGENDAMENTO_TOOL_NAME = "preparar_agendamento";
const CONFIRMAR_AGENDAMENTO_TOOL_NAME = "confirmar_agendamento";

/** Nome de tool de agenda → true. Um só lugar para o despacho e o tools[]. */
const NOMES_DE_AGENDA: ReadonlySet<string> = new Set([
  LISTAR_TIPOS_TOOL_NAME,
  ACHAR_HORARIO_TOOL_NAME,
  LISTAR_COMPROMISSOS_TOOL_NAME,
  PREPARAR_AGENDAMENTO_TOOL_NAME,
  CONFIRMAR_AGENDAMENTO_TOOL_NAME,
]);


const INSTRUCAO_ENCERRAR_CHAMADA = `

Quando a conversa chegar a uma conclusão natural (o cliente se despediu, o
assunto foi resolvido, ou não há mais nada a tratar), diga a despedida em
voz e, na mesma resposta, chame a function "${ENCERRAR_CHAMADA_TOOL_NAME}"
para desligar a ligação. Não chame antes de terminar de falar a despedida.

Quando o cliente perguntar algo específico da empresa (preço, política,
horário, procedimento, catálogo) que você não tem certeza, chame a function
"${CONSULTAR_CONHECIMENTO_TOOL_NAME}" com a pergunta antes de responder — não
invente. Se a busca não achar nada, diga que vai verificar e retornar, não
afirme um fato sem fonte.`;

/**
 * Ligação RECEBIDA: quem atende fala primeiro. Sem isto a IA ficava calada até
 * ouvir voz — o semantic_vad só cria resposta quando detecta fala — e quem
 * ligava ouvia silêncio, achando que ninguém tinha atendido (medido ao vivo em
 * 03/11/2026: 36 s e 12 s de silêncio até o cliente falar "alô"). Na ligação
 * que NÓS fazemos é o contrário: quem atende diz "alô" e a IA responde a isso,
 * então a abertura não vale para a saída.
 */
const INSTRUCAO_FALA_PRIMEIRO = `

Esta é uma ligação que o cliente fez para a empresa, e você acabou de atender.
Fale primeiro, sem esperar o cliente: cumprimente e se apresente numa frase
curta, do jeito que suas instruções acima pedem, e pergunte como pode ajudar.`;

/**
 * A agenda, dita em voz. Entra na sessão SÓ quando o worker injeta
 * `ctx.agenda` — mesma disciplina do `consultar_conhecimento`, que só aparece
 * quando há acervo: ferramenta que não existe não é oferecida ao modelo.
 *
 * As três regras que não podem faltar: horário só vem da ferramenta (o modelo
 * da Realtime não sabe que dia é hoje), nada é dito como marcado antes de
 * `confirmar_agendamento` voltar com o horário, e o resumo do preparo é LIDO
 * em voz alta seguido da PERGUNTA — sem o sim da pessoa, não há escrita.
 */
const INSTRUCAO_AGENDA = `

Nesta ligação você também cuida da agenda da empresa. Antes de oferecer um
horário, chame "${ACHAR_HORARIO_TOOL_NAME}" — nunca ofereça horário que não
veio da ferramenta, e como você não sabe a data de hoje use o campo
dias_a_frente em vez de inventar datas. Para marcar, chame
"${PREPARAR_AGENDAMENTO_TOOL_NAME}" com o tipo e o horário combinados; ele
devolve um resumo curto com dia e hora. Leia esse resumo em voz alta e
PERGUNTE se pode confirmar. Só chame "${CONFIRMAR_AGENDAMENTO_TOOL_NAME}"
depois do sim da pessoa, passando o código que veio no preparo — não fale o
código em voz alta, ele é para a ferramenta. Nunca diga que está marcado antes
de a confirmação voltar com o horário. Se a confirmação for recusada, ofereça
os horários alternativos que ela trouxer e não repita o horário recusado. Se a
pessoa já tem compromisso e quer outro dia, chame o preparo com remarcar
ligado — é o MESMO compromisso mudando de hora.`;

/**
 * As cinco tools de agenda como a Realtime API as recebe.
 *
 * Os `parameters` são o contrato MÍNIMO da fala: tipo, dia, hora e o código do
 * preparo. Não há `organization_id`, `org_id` nem `supabase` aqui — e a ponte
 * também não lê esses campos dos argumentos (ver `handleAgendaCall`), porque a
 * organização é a da ligação. `dia` é opcional de propósito: o modelo não sabe
 * que dia é hoje, então o caminho normal é `dias_a_frente`.
 */
const AGENDA_TOOLS = [
  {
    type: "function" as const,
    name: LISTAR_TIPOS_TOOL_NAME,
    description:
      "Lista os tipos de atendimento que a empresa agenda, com a duração de cada um. Use antes de falar de horário.",
    parameters: { type: "object", properties: {}, required: [] },
  },
  {
    type: "function" as const,
    name: ACHAR_HORARIO_TOOL_NAME,
    description:
      "Mostra até três horários livres de um tipo de atendimento. Use ANTES de oferecer qualquer horário à pessoa.",
    parameters: {
      type: "object",
      properties: {
        tipo: { type: "string", description: "o tipo de atendimento, como voltou em listar_tipos_de_atendimento." },
        dias_a_frente: {
          type: "number",
          description: "quantos dias olhar a partir de hoje (padrão 7). Use quando não houver um dia certo.",
        },
        dia: { type: "string", description: "dia certo, em AAAA-MM-DD, só quando a pessoa nomear a data." },
      },
      required: ["tipo"],
    },
  },
  {
    type: "function" as const,
    name: LISTAR_COMPROMISSOS_TOOL_NAME,
    description:
      "Diz o tipo e o dia e a hora dos PRÓXIMOS compromissos desta pessoa (nunca o título nem os que já passaram). Use antes de marcar de novo ou quando ela falar de um compromisso existente.",
    parameters: {
      type: "object",
      properties: {
        dia: { type: "string", description: "dia certo, em AAAA-MM-DD, só quando a pessoa nomear a data." },
      },
      required: [],
    },
  },
  {
    type: "function" as const,
    name: PREPARAR_AGENDAMENTO_TOOL_NAME,
    description:
      "Prepara a marcação (ou a remarcação) e devolve um resumo com dia e hora para você LER à pessoa e perguntar se pode confirmar. NÃO grava nada sozinho.",
    parameters: {
      type: "object",
      properties: {
        tipo: { type: "string", description: "o tipo de atendimento combinado." },
        hora: { type: "string", description: "a hora combinada, como 14:00." },
        dias_a_frente: { type: "number", description: "quantos dias olhar a partir de hoje (padrão 7)." },
        dia: { type: "string", description: "dia certo, em AAAA-MM-DD, só quando a pessoa nomear a data." },
        remarcar: { type: "boolean", description: "true quando a pessoa já tem compromisso e quer mudar o horário dele." },
      },
      required: ["tipo", "hora"],
    },
  },
  {
    type: "function" as const,
    name: CONFIRMAR_AGENDAMENTO_TOOL_NAME,
    description:
      "Confirma o que foi preparado e grava na agenda. Chame SÓ depois de a pessoa dizer sim, com o código que veio do preparo.",
    parameters: {
      type: "object",
      properties: {
        id: { type: "string", description: "o código devolvido por preparar_agendamento." },
      },
      required: ["id"],
    },
  },
] as const;

export interface AudioSocketCallContext {
  callId: string;
  organizationId: string;
  agentInstructions: string;
  /** Voz da Realtime API (marin, cedar, alloy, ...) -- configuravel por
   *  agente em Configuracoes > Agente > aba Voz. */
  voice: string;
  /** 0.25-1.5, 1.0 = padrao do modelo. */
  voiceSpeed: number;
  /** Modelo Realtime (gpt-realtime, gpt-realtime-2.1, ...) -- ver guardrails-schema.ts. */
  voiceModel?: string;
  /** Chave da OpenAI pra esta org -- ver resolverChaveOpenAiDaVoz em lib/ai/agents.ts. */
  apiKey?: string;
  onTranscriptTurn: (turn: { speaker: "agent" | "customer"; text: string }) => void;
  onCallEnded: (reason?: string) => void;
  /**
   * Duração máxima da ligação (D-117). Passou disso, a ponte encerra: sem timer,
   * quem liga e fica na linha deixa a sessão Realtime aberta, e paga, por horas.
   */
  maxDurationMs?: number;
  /**
   * true na ligação RECEBIDA: a IA abre a conversa assim que a sessão fica
   * pronta (ver INSTRUCAO_FALA_PRIMEIRO). Ausente ou false: espera o cliente
   * falar, que é o certo na ligação que nós fazemos.
   */
  falaPrimeiro?: boolean;
  /**
   * Resolvida em PARALELO com a abertura deste WebSocket (index.ts dispara
   * os dois ao mesmo tempo, não aguarda uma coisa antes da outra) — o
   * session.update só é enviado depois que isto resolve, pra saber se
   * oferece a tool de RAG ao modelo. Antes disto rodava em série (aguardado
   * em index.ts antes até de abrir o WS), e a soma dos dois round-trips era
   * demora real sentida antes da primeira interação.
   */
  knowledgeSourceIdsPromise: Promise<string[]>;
  /**
   * Busca na base de conhecimento da org (mesmo acervo do agente de texto).
   * Sempre fornecida — quem decide OFERECER a tool ao modelo ou não é o
   * tools[] montado em setupRealtime a partir de knowledgeSourceIdsPromise,
   * não a presença desta função.
   */
  searchKnowledge: (pergunta: string) => Promise<{
    trechos: Array<{ content: string; source_name?: string | null }>;
  }>;
  /**
   * A AGENDA desta ligação (#4221) — injetada pelo worker, do mesmo jeito que
   * `searchKnowledge`. A ponte NÃO cria cliente Supabase nem conhece tabela:
   * ela só declara as cinco tools, guarda o preparo pendente da ligação e
   * devolve TEXTO curto para o modelo falar. Quem executa é o handler de
   * verdade da tool de texto, montado em `agenda-da-voz.ts` com a organização
   * e o contato DA LINHA — nunca com o que o modelo escreveu.
   *
   * Ausente = a agenda não é oferecida: as cinco tools não são declaradas e
   * `INSTRUCAO_AGENDA` não entra na sessão.
   */
  agenda?: AgendaDaVoz;
}

/**
 * Leitura dos argumentos da agenda — CAMPO A CAMPO, de propósito.
 *
 * O JSON vem do modelo; nada aqui repassa o objeto cru. Assim um
 * `organization_id` (ou `org_id`, ou `supabase`) que o modelo invente não
 * encontra caminho: a organização e o cliente da escrita são os da LIGAÇÃO.
 */
function lerTexto(valor: unknown): string {
  return typeof valor === "string" ? valor.trim() : "";
}

function lerDias(valor: unknown): number | undefined {
  const n = typeof valor === "number" ? valor : Number.NaN;
  if (!Number.isFinite(n)) return undefined;
  const inteiro = Math.trunc(n);
  return inteiro >= 1 ? inteiro : undefined;
}

/** Monta um frame AudioSocket (tipo + tamanho BE + payload). */
function buildFrame(type: number, payload: Buffer): Buffer {
  const header = Buffer.alloc(3);
  header[0] = type;
  header.writeUInt16BE(payload.length, 1);
  return Buffer.concat([header, payload]);
}

const FRAME_MS = 20;
const FRAME_BYTES = 320; // 20ms @ 8kHz, PCM16 mono
const BYTES_POR_MS = FRAME_BYTES / FRAME_MS;
/** Chave do `metadata` do `response.create` que pede a leitura do resumo — volta no `response.done`. */
const CHAVE_DA_LEITURA = "leitura_do_preparo";
/**
 * Releituras por preparo (cortadas, sem fala, sem o dia e a hora na
 * transcrição, ou pedidas pela recusa do confirmar). Passou disso, o preparo é
 * descartado e o agente diz que a equipe confirma — nada é gravado.
 */
const MAX_RELEITURAS_POR_PREPARO = 3;
const FRASE_DA_DESISTENCIA =
  "Não consegui confirmar o horário por aqui. Alguém da equipe vai confirmar o horário com você.";

/**
 * As `instructions` de um `response.create` valem só para aquela resposta (a
 * referência da Realtime API as aceita por resposta), e a documentação não diz
 * se somam às da sessão — por isso vão com as instruções do agente na frente.
 */
function instrucaoDaLeitura(resumo: string): string {
  return (
    `\n\nAgora leia à pessoa, por inteiro e sem resumir, o horário que foi preparado: ${resumo} ` +
    `Diga o dia e a hora exatamente como estão, no idioma da conversa, e depois pergunte se pode confirmar. ` +
    `Não chame nenhuma ferramenta nesta resposta e não diga nenhum código.`
  );
}
const INSTRUCAO_DA_DESISTENCIA =
  `\n\nNão deu para confirmar o horário nesta ligação, e nada foi marcado. Diga à pessoa, no idioma da conversa, ` +
  `só isto: "${FRASE_DA_DESISTENCIA}" Não chame nenhuma ferramenta nesta resposta.`;

/** O que o `response.create` depois de uma tool pede: a leitura do preparo ou a desistência dele. */
type PedidoDeResposta = { tipo: "leitura"; id: string } | { tipo: "desistencia" };

export class AudioSocketCallBridge {
  private realtimeWs: WebSocket;
  private recvBuffer = Buffer.alloc(0);
  private isTalkspurtStart = true;
  private closed = false;
  /** setado quando o modelo chama a function de encerrar — a fila de
   *  áudio pendente ainda drena normalmente antes do hangup de fato. */
  private endCallRequested = false;
  /** call_id -> nome da function, preenchido em response.output_item.added
   *  (onde o nome chega) e consumido em response.function_call_arguments.done
   *  (onde os argumentos chegam completos, mas sem o nome de novo). */
  private pendingFunctionCalls = new Map<string, string>();

  /**
   * O QUE ESTÁ PREPARADO NESTA LIGAÇÃO (#4221) — UM SÓ, por código opaco.
   *
   * `preparar_agendamento` NÃO escreve: valida, lê a agenda e guarda aqui os
   * argumentos já resolvidos (o `starts_at` que veio da consulta, o
   * compromisso a mover). `confirmar_agendamento` só aceita o código que
   * esteja AQUI — código desconhecido não tem o que executar, então a escrita
   * nem é tentada (é o caso (c) dos testes). Preparo novo SUBSTITUI o anterior:
   * o "sim" da pessoa vale para o último resumo que ela ouviu, nunca para um
   * preparo velho que continuasse vivo. Morre com a ligação.
   */
  private agendaPendente: {
    id: string;
    operacao: PreparoDaVoz["operacao"];
    args: Record<string, unknown>;
    /** O resumo que a pessoa precisa ouvir inteiro — repetido na releitura. */
    resumo: string;
    /** Dia e hora do preparo: a transcrição da leitura tem de dizê-los (`resumo-foi-lido.ts`). */
    horario: HorarioDoResumo;
    /** Releituras já pedidas para este preparo — teto em `MAX_RELEITURAS_POR_PREPARO`. */
    releituras: number;
    /**
     * `event_id` do `response.create` marcado que ainda não virou resposta
     * (`response.created` com a marca). Enquanto houver um, nenhum outro é pedido;
     * recusado pela API (`conversation_already_has_active_response`), a
     * releitura volta a ficar pendente.
     */
    pedidoEmVoo: string | null;
    /** `cortesDeFala` quando a leitura foi pedida: fala por cima depois disso corta a leitura. */
    cortesNoPedido: number;
    /**
     * `falasDoCliente` quando a LEITURA terminou de tocar — a TRAVA. Leitura é
     * só a resposta que volta no `response.done` com
     * `metadata.leitura_do_preparo` igual ao código deste preparo: marca que só
     * o bridge põe, no `response.create` que pede a leitura. Um "posso
     * confirmar?" curto do modelo nunca vira leitura. `null` =
     * ainda não armada: o resumo não terminou de ser dito, e nenhum "sim" vale.
     */
    falasNaLeitura: number | null;
    /**
     * A resposta da leitura terminou de ser GERADA (`response.done`), mas o
     * áudio dela ainda está na fila de saída: a OpenAI gera mais rápido que o
     * tempo real, e o pacer toca 20 ms por quadro. A trava só arma quando a
     * fila esvazia (`pumpOutboundQueue`) — senão um "sim" dito enquanto o
     * resumo ainda tocava contaria.
     */
    aguardandoFimDoAudio: boolean;
    /**
     * A leitura foi cortada pela fala da pessoa (fila esvaziada ou resposta
     * marcada que não terminou), não disse o dia e a hora, ou o pedido dela foi
     * recusado: o bridge pede uma nova leitura marcada assim que puder
     * (`pedirReleituraSePreciso`). Só volta a false quando a resposta marcada é
     * CRIADA (`response.created`) — pedido enviado não é pedido atendido.
     */
    releituraPendente: boolean;
  } | null = null;
  /**
   * Fala por cima (barge-in). Contagem em BYTES de PCM16 a 8 kHz (16 bytes = 1
   * ms): o que já entrou na fila e o que o pacer já escreveu no socket. Cada
   * item de áudio do modelo guarda onde começou e onde termina nessa contagem,
   * para o `conversation.item.truncate` dizer quanto dele foi de fato tocado.
   */
  private bytesEnfileirados = 0;
  private bytesTocados = 0;
  private itensNaFila: Array<{ itemId: string; responseId: string; contentIndex: number; inicio: number; fim: number }> = [];
  /** Respostas cujo áudio foi descartado pela fala por cima: delta tardio é jogado fora e o `response.done` delas nunca arma a trava. */
  private respostasInterrompidas = new Set<string>();
  /** Entre `speech_started` e o fim do turno da pessoa: o bridge não pede resposta por cima dela. */
  private clienteFalando = false;
  /** A resposta entre `response.created` e `response.done`: a fala por cima a marca como interrompida. */
  private respostaEmAndamento: string | null = null;
  /** Quantos `speech_started` a ligação teve — a leitura pedida antes de um corte não arma a trava. */
  private cortesDeFala = 0;
  /** Transcrição do áudio de cada resposta em andamento (`response.output_audio_transcript.done`). */
  private transcricoes = new Map<string, string>();
  /** Respostas que NARRARAM `encerrar_chamada` no texto: o pedido só vale se ela terminar inteira. */
  private narracoesDeEncerrar = new Set<string>();
  /** Sequência dos `event_id` de cliente dos pedidos marcados. */
  private seqDeEvento = 0;
  /**
   * Turnos de fala do CLIENTE (`input_audio_buffer.committed`). A confirmação
   * só grava se a pessoa falou DEPOIS de o resumo terminar de ser dito
   * (`response.done` da resposta que o leu): sem isso, o "sim" seria só o
   * modelo obedecendo a instrução — ou uma fala que atravessou a leitura. Não
   * lê o conteúdo — quem decide se a resposta foi "sim" continua sendo o modelo.
   */
  private falasDoCliente = 0;
  /** Só o contador: o código é `prep-1`, `prep-2` — opaco, curto e nunca um UUID. */
  private agendaSeq = 0;
  /** Preparos PEDIDOS: o que volta da agenda depois de um pedido mais novo não arma nada. */
  private preparosPedidos = 0;

  /**
   * false até o session.update ser enviado com sucesso (ver setupRealtime,
   * evento "open"). Áudio do cliente que chega ANTES disso (handshake TLS +
   * round-trip de knowledgeSourceIdsPromise) ia direto pro método antigo, que
   * só mandava pra OpenAI se `readyState === OPEN` — e descartava em
   * silêncio o resto. Reportado ao vivo como "demora na primeira interação":
   * quem falava assim que a ligação atendia tinha a fala inicial jogada
   * fora. Agora esse áudio fica em `preOpenAudioBuffer` e é drenado assim
   * que a sessão fica pronta.
   */
  private realtimeReady = false;
  private preOpenAudioBuffer: Buffer[] = [];

  // Fila de PCM16 pendente pra mandar pro Asterisk + um pacer que dreia um
  // frame de 320 bytes a cada 20ms — SEM isto, "response.output_audio.delta"
  // chega em rajadas (a OpenAI gera mais rápido que tempo real) e escrever
  // tudo de uma vez no TCP faz o Asterisk tocar mais rápido que o normal.
  // Ouvido ao vivo: "conversa acelerada e picada". RTP não tem esse problema
  // porque carrega timestamp — jitter buffer do outro lado reconstrói o
  // tempo certo sozinho; AudioSocket é só bytes crus, o pacing é nosso.
  private outboundQueue = Buffer.alloc(0);
  private pacerTimer: NodeJS.Timeout | null = null;
  private durationTimer: NodeJS.Timeout | null = null;

  private readonly realtimeModel: string;

  /**
   * O uso medido da sessão, somado a cada `response.done` — vira a linha de
   * `llm_calls` no fim da ligação (`index.ts`, `finalizeAudioSocketCall`). Ver
   * `./uso-da-sessao.ts` para o que é medido e o que NÃO é (o preço).
   */
  private uso: UsoDaSessao = usoVazio();
  /** Handshake recusado pela OpenAI: a sessão nem abriu, e a linha sai como erro. */
  private erroDeAbertura: { message: string; status?: number } | null = null;

  /** O que a ligação consumiu até agora, e se a sessão falhou ao abrir. */
  usoDaSessao(): { modelo: string; uso: UsoDaSessao; erro: { message: string; status?: number } | null } {
    return { modelo: this.realtimeModel, uso: this.uso, erro: this.erroDeAbertura };
  }

  constructor(
    private socket: Socket,
    private ctx: AudioSocketCallContext,
  ) {
    this.realtimeModel = ctx.voiceModel ?? REALTIME_MODEL_FALLBACK;
    const apiKey = ctx.apiKey || process.env.OPENAI_API_KEY!;
    const realtimeUrl = `wss://api.openai.com/v1/realtime?model=${this.realtimeModel}`;
    this.realtimeWs = new WebSocket(realtimeUrl, {
      headers: { Authorization: `Bearer ${apiKey}` },
    });

    // Sem isto o algoritmo de Nagle empaca nossos writes pequenos e
    // frequentes (frames de 323 bytes a cada 20ms) esperando encher um
    // buffer maior antes de mandar — ouvido ao vivo como áudio picado
    // mesmo com os frames certos chegando no Asterisk.
    this.socket.setNoDelay(true);

    this.setupSocket();
    this.setupRealtime();

    this.pacerTimer = setInterval(() => this.pumpOutboundQueue(), FRAME_MS);

    if (ctx.maxDurationMs && ctx.maxDurationMs > 0) {
      this.durationTimer = setTimeout(() => this.handleEnd(MOTIVO_LIMITE_DE_DURACAO), ctx.maxDurationMs);
    }
  }

  /** Roda a cada 20ms — manda NO MÁXIMO um frame por tick, nunca a fila inteira de uma vez. */
  private pumpOutboundQueue() {
    if (this.socket.destroyed) return;

    if (this.outboundQueue.length >= FRAME_BYTES) {
      const frame = this.outboundQueue.subarray(0, FRAME_BYTES);
      this.outboundQueue = this.outboundQueue.subarray(FRAME_BYTES);
      this.socket.write(buildFrame(FRAME_TYPE.AUDIO, frame));
      this.registrarTocado(FRAME_BYTES);
      this.isTalkspurtStart = false;
      return;
    }

    // Sem quadro cheio na fila: o resumo já foi tocado inteiro (o resto menor
    // que um quadro nunca sai antes do próximo áudio). Só agora a trava arma.
    const pendente = this.agendaPendente;
    if (pendente?.aguardandoFimDoAudio) {
      pendente.aguardandoFimDoAudio = false;
      // Com a pessoa falando, a trava nunca arma: a leitura conta como cortada.
      if (this.clienteFalando) pendente.releituraPendente = true;
      else pendente.falasNaLeitura = this.falasDoCliente;
    }

    // Sem áudio cheio de 320 bytes pendente: só encerra se o modelo já
    // pediu (endCallRequested) — a despedida some do meio da frase se a
    // gente fechar sem antes drenar o restinho que sobrou (< 1 frame).
    if (!this.endCallRequested) return;
    if (this.outboundQueue.length > 0) {
      this.socket.write(buildFrame(FRAME_TYPE.AUDIO, this.outboundQueue));
      this.registrarTocado(this.outboundQueue.length);
      this.outboundQueue = Buffer.alloc(0);
      return; // mais um tick de 20ms pro Asterisk tocar isto antes do hangup
    }
    this.handleEnd("ia encerrou a chamada");
  }

  /** Avança a contagem do que tocou e esquece os itens que já saíram inteiros. */
  private registrarTocado(bytes: number) {
    this.bytesTocados += bytes;
    while (this.itensNaFila.length > 0 && this.itensNaFila[0]!.fim <= this.bytesTocados) this.itensNaFila.shift();
  }

  /**
   * FALA POR CIMA (barge-in). Na conexão por WebSocket quem toca o áudio é o
   * cliente, então é ele quem para: ao `input_audio_buffer.speech_started`, o
   * guia "Realtime conversations" da OpenAI manda parar de tocar na hora,
   * descartar o áudio enfileirado e mandar `conversation.item.truncate` com o
   * que de fato tocou (`audio_end_ms`) — senão o modelo "lembra" de ter dito o
   * que a pessoa nunca ouviu. Sem isto a fila local seguia tocando por cima
   * dela até acabar.
   *
   * Na despedida (`endCallRequested`) a fila NÃO é esvaziada: fila vazia faz o
   * pacer desligar na hora, e a despedida sumiria. Sobra menor que um quadro
   * (o pacer só toca quadro cheio) não é fala em curso: o truncate apagaria a
   * transcrição do item no servidor a cada turno, por menos de 20 ms de áudio.
   */
  private interromperFalaDoAgente() {
    // Toda fala por cima corta a resposta em andamento — mesmo antes de o áudio
    // dela chegar (fila vazia) e mesmo na despedida.
    if (this.respostaEmAndamento) this.respostasInterrompidas.add(this.respostaEmAndamento);
    // A leitura do resumo foi cortada no meio: a trava não pode armar com o
    // que sobrou (o pacer armaria no próximo tique, com a fila agora vazia).
    const pendente = this.agendaPendente;
    if (pendente && pendente.aguardandoFimDoAudio) {
      pendente.aguardandoFimDoAudio = false;
      pendente.releituraPendente = true;
    }

    if (this.endCallRequested || this.outboundQueue.length < FRAME_BYTES) return;

    for (const item of this.itensNaFila) {
      this.respostasInterrompidas.add(item.responseId);
      const tocado = Math.min(Math.max(this.bytesTocados - item.inicio, 0), item.fim - item.inicio);
      if (this.realtimeWs.readyState === WebSocket.OPEN) {
        this.realtimeWs.send(
          JSON.stringify({
            type: "conversation.item.truncate",
            item_id: item.itemId,
            content_index: item.contentIndex,
            audio_end_ms: Math.floor(tocado / BYTES_POR_MS),
          }),
        );
      }
    }
    this.itensNaFila = [];
    this.bytesEnfileirados = this.bytesTocados;
    this.outboundQueue = Buffer.alloc(0);
  }

  private setupSocket() {
    this.socket.on("data", (chunk) => {
      this.recvBuffer = Buffer.concat([this.recvBuffer, chunk]);
      this.drainFrames();
    });
    this.socket.on("close", () => this.handleEnd("socket fechado"));
    this.socket.on("error", (err) => console.error(`[audiosocket] call=${this.ctx.callId} erro no socket:`, err.message));
  }

  /** Consome quantos frames completos já estiverem no buffer acumulado. */
  private drainFrames() {
    while (this.recvBuffer.length >= 3) {
      const type = this.recvBuffer[0];
      const len = this.recvBuffer.readUInt16BE(1);
      if (this.recvBuffer.length < 3 + len) return; // frame incompleto, espera mais dados

      const payload = this.recvBuffer.subarray(3, 3 + len);
      this.recvBuffer = this.recvBuffer.subarray(3 + len);

      if (type === FRAME_TYPE.AUDIO) {
        this.sendAudioToRealtime(pcm16ToUlaw(payload));
      } else if (type === FRAME_TYPE.HANGUP) {
        this.handleEnd("hangup frame");
      }
      // UUID (0x01) já foi consumido por quem aceitou a conexão, antes de
      // instanciar esta classe — DTMF (0x03) ignorado, sem uso ainda.
    }
  }

  private handleEnd(reason: string) {
    if (this.closed) return;
    this.closed = true;
    console.info(`[audiosocket] call=${this.ctx.callId} encerrando (${reason})`);
    this.ctx.onCallEnded(reason);
    this.close();
  }

  private setupRealtime() {
    this.realtimeWs.on("open", async () => {
      // Roda em paralelo com o handshake deste WS (index.ts dispara os dois
      // ao mesmo tempo) — só espera aqui, no momento em que já precisamos
      // saber se oferece a tool de RAG ou não.
      const knowledgeSourceIds = await this.ctx.knowledgeSourceIdsPromise;

      console.info(`[realtime] call=${this.ctx.callId} websocket aberto, enviando session.update`);
      this.realtimeWs.send(
        JSON.stringify({
          type: "session.update",
          session: {
            type: "realtime",
            model: this.realtimeModel,
            output_modalities: ["audio"],
            instructions:
              this.ctx.agentInstructions +
              INSTRUCAO_ENCERRAR_CHAMADA +
              (this.ctx.agenda ? INSTRUCAO_AGENDA : "") +
              (this.ctx.falaPrimeiro ? INSTRUCAO_FALA_PRIMEIRO : ""),
            audio: {
              input: {
                format: { type: "audio/pcmu" },
                // server_vad com threshold alto ainda disparava com ruído de
                // linha/eco de viva-voz -- ele julga só volume, sem saber se o
                // som é fala de verdade. semantic_vad usa um classificador que
                // avalia o CONTEÚDO (é fala? faz sentido como turno
                // terminado?), não só amplitude -- muito mais resistente a
                // ruído/eco. eagerness padrão "low": espera mais confiança antes
                // de considerar que a pessoa terminou de falar, custa latência
                // (pode passar de segundos) mas evita a IA emendar resposta em
                // cima de nada. Linha limpa: VOICE_VAD_EAGERNESS=auto.
                turn_detection: { type: "semantic_vad", eagerness: ESPERA_DA_VEZ },
                // Sem `language`, o Whisper detecta automaticamente a cada
                // trecho -- e erra de vez em quando (ruído de linha, palavra
                // ambígua), transcrevendo em outro idioma no meio da
                // ligação. Forçar "pt" corta a detecção errada de vez.
                transcription: { model: "whisper-1", language: "pt" },
              },
              output: {
                format: { type: "audio/pcmu" },
                // Configuráveis por agente (Configurações > Agente > aba
                // Voz) -- default "marin"/0.85, ver AGENT_CONFIG_DEFAULTS.
                voice: this.ctx.voice,
                speed: this.ctx.voiceSpeed,
              },
            },
            tools: [
              {
                type: "function",
                name: ENCERRAR_CHAMADA_TOOL_NAME,
                description:
                  "Encerra a ligação. Use depois de dizer a despedida final ao cliente, quando a conversa chegou a uma conclusão natural.",
                parameters: { type: "object", properties: {}, required: [] },
              },
              ...(knowledgeSourceIds.length > 0
                ? [
                    {
                      type: "function" as const,
                      name: CONSULTAR_CONHECIMENTO_TOOL_NAME,
                      description:
                        "Busca na base de conhecimento da empresa (documentos, FAQ, políticas, catálogo) por uma pergunta específica do cliente. Use antes de responder algo que dependa de informação da empresa que você não tem certeza.",
                      parameters: {
                        type: "object",
                        properties: {
                          pergunta: {
                            type: "string",
                            description: "A pergunta ou tópico a buscar na base de conhecimento.",
                          },
                        },
                        required: ["pergunta"],
                      },
                    },
                  ]
                : []),
              // Agenda: declarada SÓ com `ctx.agenda` (ver INSTRUCAO_AGENDA).
              ...(this.ctx.agenda ? AGENDA_TOOLS : []),
            ],
            tool_choice: "auto",
          },
        }),
      );

      // Ligação recebida: a IA abre a conversa. Vai ANTES de drenar o áudio
      // acumulado — se a fala do cliente fosse primeiro, o VAD poderia criar
      // uma resposta ao mesmo tempo que esta, e a API recusa a segunda
      // ("conversation_already_has_active_response"). Se o cliente falar por
      // cima da saudação, o semantic_vad a interrompe, como em qualquer turno.
      if (this.ctx.falaPrimeiro) {
        console.info(`[realtime] call=${this.ctx.callId} ligação recebida: IA abre a conversa`);
        this.realtimeWs.send(JSON.stringify({ type: "response.create" }));
      }

      // Sessão configurada — agora sim dá pra mandar áudio pra API. Drena o
      // que ficou acumulado em preOpenAudioBuffer enquanto o WS ainda abria
      // (ver comentário do campo).
      this.realtimeReady = true;
      for (const chunk of this.preOpenAudioBuffer) {
        this.realtimeWs.send(JSON.stringify({ type: "input_audio_buffer.append", audio: chunk.toString("base64") }));
      }
      this.preOpenAudioBuffer = [];
    });

    this.realtimeWs.on("message", (raw) => {
      const event = JSON.parse(raw.toString());

      if (event.type !== "response.output_audio.delta") {
        console.info(`[realtime] call=${this.ctx.callId} evento: ${event.type}`);
      }

      switch (event.type) {
        case "response.created": {
          this.isTalkspurtStart = true;
          const criada = (event.response ?? {}) as { id?: unknown; metadata?: Record<string, unknown> | null };
          this.respostaEmAndamento = typeof criada.id === "string" ? criada.id : null;
          // A resposta marcada nasceu: só agora a releitura pedida deixa de estar pendente.
          const pendente = this.agendaPendente;
          if (pendente && criada.metadata?.[CHAVE_DA_LEITURA] === pendente.id) {
            pendente.pedidoEmVoo = null;
            pendente.releituraPendente = false;
          }
          break;
        }
        case "response.output_audio.delta": {
          // Áudio tardio de uma resposta já cortada pela fala da pessoa: não toca.
          if (typeof event.response_id === "string" && this.respostasInterrompidas.has(event.response_id)) break;
          this.sendAudioToAsterisk(Buffer.from(event.delta, "base64"), {
            itemId: typeof event.item_id === "string" ? event.item_id : null,
            responseId: typeof event.response_id === "string" ? event.response_id : null,
            contentIndex: typeof event.content_index === "number" ? event.content_index : 0,
          });
          break;
        }
        // A pessoa começou a falar: se o agente ainda tem áudio por tocar, para.
        case "input_audio_buffer.speech_started":
          this.clienteFalando = true;
          this.cortesDeFala += 1;
          this.interromperFalaDoAgente();
          break;
        case "input_audio_buffer.speech_stopped":
          this.clienteFalando = false;
          break;
        case "response.output_audio_transcript.done": {
          // Visto ao vivo em 17/09: o modelo às vezes NARRA a function em vez
          // de chamá-la de verdade -- duas variações JÁ vistas na mesma
          // sessão de testes: "...Até mais! \n\n(functions.encerrar_chamada)"
          // e "...\n\n{chamar função: encerrar_chamada}" -- sem nenhum
          // response.function_call_arguments.done correspondente em nenhuma
          // das duas. Não é um formato fixo (parênteses/chaves, inglês/
          // português variam), então a detecção é só pelo NOME da tool
          // aparecer no texto -- um identificador técnico que não ocorre em
          // fala natural -- em vez de casar uma sintaxe específica. Sem isto
          // a ligação nunca desliga sozinha nesses casos: response.done
          // (abaixo) só vê function_call de verdade quando o mecanismo
          // estruturado da Realtime API é usado, que aqui não aconteceu.
          const respostaDaFala = typeof event.response_id === "string" ? event.response_id : null;
          if (respostaDaFala !== null && typeof event.transcript === "string") {
            const anterior = this.transcricoes.get(respostaDaFala);
            this.transcricoes.set(respostaDaFala, anterior ? `${anterior} ${event.transcript}` : event.transcript);
          }
          const narracaoDeEncerrar = new RegExp(ENCERRAR_CHAMADA_TOOL_NAME, "i").test(event.transcript);
          if (narracaoDeEncerrar) {
            console.info(`[realtime] call=${this.ctx.callId} modelo narrou a function de encerrar em texto (fallback ativado)`);
            // Decide no `response.done`: despedida cancelada ou interrompida não desliga.
            if (respostaDaFala !== null) this.narracoesDeEncerrar.add(respostaDaFala);
            else this.endCallRequested = true;
          }
          // A limpeza tira qualquer trecho entre parênteses/chaves que
          // mencione a tool, mais a forma solta sem wrapper nenhum -- não dá
          // pra saber de antemão qual sintaxe o modelo vai improvisar.
          const transcriptLimpo = event.transcript
            .replace(new RegExp(`[\\(\\{][^)}]*${ENCERRAR_CHAMADA_TOOL_NAME}[^)}]*[\\)\\}]`, "gi"), "")
            .replace(new RegExp(`functions?\\.${ENCERRAR_CHAMADA_TOOL_NAME}`, "gi"), "")
            .trim();
          this.ctx.onTranscriptTurn({ speaker: "agent", text: transcriptLimpo });
          break;
        }
        // Fim de um turno do cliente (o VAD fechou o áudio). Chega ANTES da
        // resposta que esse turno dispara — a transcrição, não: ela é
        // assíncrona e pode vir depois da chamada de função.
        case "input_audio_buffer.committed":
          this.falasDoCliente += 1;
          this.clienteFalando = false;
          break;
        case "conversation.item.input_audio_transcription.completed":
          this.ctx.onTranscriptTurn({ speaker: "customer", text: event.transcript });
          break;
        case "response.output_item.added": {
          const item = event.item as { type?: string; call_id?: string; name?: string } | undefined;
          if (item?.type === "function_call" && item.call_id && item.name) {
            this.pendingFunctionCalls.set(item.call_id, item.name);
          }
          break;
        }
        case "response.function_call_arguments.done": {
          const nome = this.pendingFunctionCalls.get(event.call_id);
          this.pendingFunctionCalls.delete(event.call_id);
          if (nome === CONSULTAR_CONHECIMENTO_TOOL_NAME) {
            void this.handleKnowledgeQuery(event.call_id, event.arguments);
          } else if (nome !== undefined && NOMES_DE_AGENDA.has(nome)) {
            void this.handleAgendaCall(nome, event.call_id, event.arguments);
          }
          break;
        }
        case "response.done": {
          this.uso = somarUsoDaResposta(this.uso, event.response?.usage);
          const feita = (event.response ?? {}) as { id?: unknown; status?: string };
          const idDaFeita = typeof feita.id === "string" ? feita.id : null;
          const interrompida = idDaFeita !== null && this.respostasInterrompidas.has(idDaFeita);
          const releerAgora = this.armarTravaDaLeitura(event.response);
          const output = (event.response?.output ?? []) as Array<{ type?: string; name?: string }>;
          const pediuEncerrar =
            output.some((item) => item.type === "function_call" && item.name === ENCERRAR_CHAMADA_TOOL_NAME) ||
            (idDaFeita !== null && this.narracoesDeEncerrar.has(idDaFeita));
          if (pediuEncerrar) {
            // Despedida cancelada ou cortada pela fala da pessoa: ela está falando, a ligação segue.
            if (feita.status === "completed" && !interrompida) {
              console.info(`[realtime] call=${this.ctx.callId} agente pediu pra encerrar a chamada`);
              this.endCallRequested = true;
            } else {
              console.info(`[realtime] call=${this.ctx.callId} pedido de encerrar ignorado: a despedida não terminou`);
            }
          }
          if (releerAgora) {
            if (!this.endCallRequested && !this.clienteFalando) this.pedirReleitura();
          } else {
            this.pedirReleituraSePreciso(event.response);
          }
          if (idDaFeita !== null) {
            this.respostasInterrompidas.delete(idDaFeita);
            this.transcricoes.delete(idDaFeita);
            this.narracoesDeEncerrar.delete(idDaFeita);
          }
          if (this.respostaEmAndamento === idDaFeita || idDaFeita === null) this.respostaEmAndamento = null;
          break;
        }
        case "error": {
          console.error(`[realtime] call=${this.ctx.callId} erro:`, JSON.stringify(event.error));
          // O pedido de leitura foi recusado porque havia resposta ativa: a
          // releitura volta a ficar pendente (e o próximo pedido conta no teto).
          const erro = (event.error ?? {}) as { code?: unknown; event_id?: unknown };
          const pendente = this.agendaPendente;
          if (
            pendente?.pedidoEmVoo &&
            erro.code === "conversation_already_has_active_response" &&
            (erro.event_id === undefined || erro.event_id === null || erro.event_id === pendente.pedidoEmVoo)
          ) {
            pendente.pedidoEmVoo = null;
            pendente.releituraPendente = true;
          }
          break;
        }
      }
    });

    this.realtimeWs.on("unexpected-response", (_req, res) => {
      let body = "";
      res.on("data", (chunk) => (body += chunk));
      res.on("end", () => {
        this.erroDeAbertura = {
          message: `handshake rejeitado: ${body}`.slice(0, 500),
          ...(typeof res.statusCode === "number" ? { status: res.statusCode } : {}),
        };
        console.error(`[realtime] call=${this.ctx.callId} handshake rejeitado, HTTP ${res.statusCode}: ${body}`);
      });
    });

    this.realtimeWs.on("close", (code, reason) => {
      console.info(`[realtime] call=${this.ctx.callId} ws fechado, code=${code} reason=${reason}`);
      this.handleEnd("openai ws fechado");
    });
  }

  private sendAudioToRealtime(ulawChunk: Buffer) {
    if (!this.realtimeReady) {
      this.preOpenAudioBuffer.push(ulawChunk);
      return;
    }
    if (this.realtimeWs.readyState !== WebSocket.OPEN) return;
    this.realtimeWs.send(
      JSON.stringify({ type: "input_audio_buffer.append", audio: ulawChunk.toString("base64") }),
    );
  }

  /**
   * Roda a busca, devolve o resultado como function_call_output e pede uma
   * NOVA resposta (response.create) pro modelo continuar falando com a
   * informação em mãos — sem isto o turno fica parado esperando algo que
   * nunca chega, porque o resultado da function sozinho não dispara resposta.
   */
  private async handleKnowledgeQuery(callId: string, argsJson: string) {
    let pergunta = "";
    try {
      pergunta = (JSON.parse(argsJson) as { pergunta?: string }).pergunta ?? "";
    } catch {
      // argumentos malformados -- segue com pergunta vazia, cai no "nada encontrado" abaixo
    }

    let output: string;
    try {
      const resultado = pergunta.trim() === "" ? { trechos: [] } : await this.ctx.searchKnowledge(pergunta);
      output =
        resultado.trechos.length > 0
          ? resultado.trechos.map((t) => `[${t.source_name ?? "material"}] ${t.content}`).join("\n\n")
          : "Nada encontrado na base de conhecimento para esta pergunta -- responda com o que você já sabe e não invente fatos.";
    } catch (err) {
      console.error(
        `[realtime] call=${this.ctx.callId} busca de conhecimento falhou:`,
        err instanceof Error ? err.message : err,
      );
      output = "A base de conhecimento está indisponível agora -- responda com o que você já sabe e não invente fatos.";
    }

    this.responderFunctionCall(callId, output);
  }

  /**
   * Devolve o resultado de QUALQUER function call e pede a resposta seguinte.
   *
   * É o mesmo par que `handleKnowledgeQuery` já fazia (function_call_output +
   * response.create) — sem o `response.create` o turno fica parado esperando
   * algo que nunca chega, porque o resultado da function sozinho não dispara
   * resposta.
   */
  private responderFunctionCall(callId: string, output: string, pedido?: PedidoDeResposta) {
    if (this.realtimeWs.readyState !== WebSocket.OPEN) return;
    this.realtimeWs.send(
      JSON.stringify({
        type: "conversation.item.create",
        item: { type: "function_call_output", call_id: callId, output },
      }),
    );
    const pendente = this.agendaPendente;
    if (pedido?.tipo === "leitura" && pendente?.id === pedido.id) {
      this.realtimeWs.send(JSON.stringify(this.pedidoDeLeitura(pendente)));
    } else if (pedido?.tipo === "desistencia") {
      this.realtimeWs.send(JSON.stringify(this.pedidoDeDesistencia()));
    } else {
      this.realtimeWs.send(JSON.stringify({ type: "response.create" }));
    }
  }

  /**
   * `response.create` que pede a LEITURA do resumo, marcado com o código do
   * preparo. O `metadata` volta no `response.created` e no `response.done` (guia
   * "Realtime conversations" da OpenAI) — é por ele, e só por ele, que a trava
   * reconhece a leitura. `tool_choice: "none"` e `instructions` próprias: a
   * resposta só lê o resumo e pergunta, sem chamar ferramenta.
   */
  private pedidoDeLeitura(pendente: NonNullable<AudioSocketCallBridge["agendaPendente"]>) {
    const eventId = `leitura-${pendente.id}-${++this.seqDeEvento}`;
    pendente.pedidoEmVoo = eventId;
    pendente.cortesNoPedido = this.cortesDeFala;
    return {
      type: "response.create",
      event_id: eventId,
      response: {
        metadata: { [CHAVE_DA_LEITURA]: pendente.id },
        tool_choice: "none",
        instructions: this.ctx.agentInstructions + instrucaoDaLeitura(pendente.resumo),
      },
    };
  }

  /** A frase fixa de quando o preparo é descartado pelo teto: sem marca, sem ferramenta. */
  private pedidoDeDesistencia() {
    return {
      type: "response.create",
      response: { tool_choice: "none", instructions: this.ctx.agentInstructions + INSTRUCAO_DA_DESISTENCIA },
    };
  }

  /**
   * A leitura do resumo foi cortada pela fala da pessoa: assim que a resposta
   * à interrupção terminar, o bridge pede uma NOVA leitura, marcada. Só pede
   * quando dá para pedir sem atropelar nada: a resposta terminou sem chamar
   * ferramenta (quem chama ferramenta já recebe um `response.create` do
   * resultado), a pessoa não está falando e a ligação não está se despedindo.
   */
  private pedirReleituraSePreciso(resposta: unknown) {
    const pendente = this.agendaPendente;
    if (!pendente?.releituraPendente || pendente.pedidoEmVoo !== null) return;
    if (this.endCallRequested || this.clienteFalando) return;
    const r = (resposta ?? {}) as { status?: string; output?: Array<{ type?: string }>; metadata?: Record<string, unknown> | null };
    if (r.status !== "completed" || r.metadata?.[CHAVE_DA_LEITURA] !== undefined) return;
    if ((r.output ?? []).some((item) => item.type === "function_call")) return;
    this.pedirReleitura();
  }

  /**
   * Pede a releitura do preparo pendente — ou, no teto de releituras, descarta
   * o preparo e pede a frase de que a equipe confirma. Nada é gravado.
   */
  private pedirReleitura() {
    const pendente = this.agendaPendente;
    if (!pendente || this.realtimeWs.readyState !== WebSocket.OPEN) return;
    if (pendente.releituras >= MAX_RELEITURAS_POR_PREPARO) {
      console.info(`[realtime] call=${this.ctx.callId} preparo ${pendente.id} descartado: teto de releituras`);
      this.agendaPendente = null;
      this.realtimeWs.send(JSON.stringify(this.pedidoDeDesistencia()));
      return;
    }
    pendente.releituras += 1;
    this.realtimeWs.send(
      JSON.stringify({
        type: "conversation.item.create",
        item: {
          type: "message",
          role: "system",
          content: [
            {
              type: "input_text",
              text:
                `A leitura do resumo foi interrompida e a pessoa não o ouviu inteiro. Leia de novo, por inteiro: ${pendente.resumo} ` +
                `Depois pergunte se pode confirmar.`,
            },
          ],
        },
      }),
    );
    this.realtimeWs.send(JSON.stringify(this.pedidoDeLeitura(pendente)));
  }

  /**
   * As cinco tools de agenda (#4221).
   *
   * O que sai daqui para o modelo é TEXTO curto — nunca `JSON.stringify` e
   * nunca um UUID: o modelo lê o texto, e o que ele lê ele pode falar. O
   * código do preparo (`prep-1`) é a ÚNICA coisa técnica que atravessa a
   * fronteira, e a instrução manda não dizê-lo em voz alta; o que ele
   * identifica fica no mapa desta ligação, não na conversa.
   *
   * ⚠️ Argumentos vindos do modelo são LIDOS CAMPO A CAMPO (`lerTexto`,
   * `lerDias`). Nada de espalhar o objeto cru: um `organization_id` enviado
   * junto não é encaminhado a lugar nenhum — a organização é sempre a de
   * `this.ctx`, que vem da linha de `voice_calls`.
   */
  private async handleAgendaCall(nome: string, callId: string, argsJson: string) {
    const agenda = this.ctx.agenda;
    if (!agenda) return;

    let args: Record<string, unknown> = {};
    try {
      const bruto = JSON.parse(argsJson) as unknown;
      if (bruto !== null && typeof bruto === "object") args = bruto as Record<string, unknown>;
    } catch {
      // argumentos malformados: cada branch trata o que falta como vazio
    }

    let output: string;
    let pedido: PedidoDeResposta | undefined;
    try {
      const resposta = await this.executarAgenda(agenda, nome, args);
      if (typeof resposta === "string") output = resposta;
      else ({ texto: output, pedido } = resposta);
    } catch (err) {
      console.error(
        `[realtime] call=${this.ctx.callId} agenda (${nome}) falhou:`,
        err instanceof Error ? err.message : err,
      );
      output =
        "A agenda não respondeu agora. Diga que vai verificar e peça para a pessoa aguardar um instante.";
    }
    // Quando o texto manda LER o resumo, o `response.create` vai marcado com o código do preparo.
    this.responderFunctionCall(callId, output, pedido);
  }

  /**
   * Arma a trava do "sim" no fim da resposta que LEU o resumo: a que volta com
   * `metadata.leitura_do_preparo` = código deste preparo, terminou
   * (`completed`), falou (item `message`), não foi cortada pela fala da pessoa
   * (fala por cima depois do pedido, resposta marcada como interrompida ou a
   * pessoa falando agora) e cuja TRANSCRIÇÃO diz o dia e a hora do preparo.
   * Qualquer outra resposta não mexe na trava; leitura cortada ou sem fala fica
   * com a releitura pendente. Devolve true quando a leitura terminou inteira
   * mas não disse o horário: aí a releitura é pedida na hora.
   */
  private armarTravaDaLeitura(resposta: unknown): boolean {
    const pendente = this.agendaPendente;
    if (!pendente) return false;
    const r = (resposta ?? {}) as {
      id?: string;
      status?: string;
      output?: Array<{ type?: string; content?: Array<{ transcript?: unknown }> }>;
      metadata?: Record<string, unknown> | null;
    };
    if (r.metadata?.[CHAVE_DA_LEITURA] !== pendente.id) return false;
    // A resposta marcada existiu (mesmo que o `response.created` não tenha trazido a marca).
    pendente.pedidoEmVoo = null;
    const falou = (r.output ?? []).some((item) => item.type === "message");
    const cortada =
      (r.id !== undefined && this.respostasInterrompidas.has(r.id)) ||
      this.cortesDeFala > pendente.cortesNoPedido ||
      this.clienteFalando;
    // Uma nova leitura recomeça a trava: só a fala depois DELA vale.
    pendente.falasNaLeitura = null;
    pendente.aguardandoFimDoAudio = false;
    if (r.status !== "completed" || !falou || cortada) {
      pendente.releituraPendente = true;
      return false;
    }
    const transcricao = [
      r.id !== undefined ? (this.transcricoes.get(r.id) ?? "") : "",
      ...(r.output ?? []).flatMap((item) =>
        (item.content ?? []).map((parte) => (typeof parte.transcript === "string" ? parte.transcript : "")),
      ),
    ].join(" ");
    if (!resumoFoiLido(pendente.horario, transcricao)) {
      pendente.releituraPendente = true;
      return true;
    }
    pendente.releituraPendente = false;
    // Fila já drenada: arma agora. Com áudio por tocar, quem arma é o pacer.
    if (this.outboundQueue.length < FRAME_BYTES) pendente.falasNaLeitura = this.falasDoCliente;
    else pendente.aguardandoFimDoAudio = true;
    return false;
  }

  /** Despacho de UMA tool de agenda → o texto que o modelo fala em seguida. */
  private async executarAgenda(
    agenda: AgendaDaVoz,
    nome: string,
    args: Record<string, unknown>,
  ): Promise<string | { texto: string; pedido: PedidoDeResposta }> {
    const tipo = lerTexto(args.tipo);
    const dia = lerTexto(args.dia);
    const diasAFrente = lerDias(args.dias_a_frente);

    switch (nome) {
      case LISTAR_TIPOS_TOOL_NAME:
        return agenda.listarTipos();

      case ACHAR_HORARIO_TOOL_NAME:
        return agenda.horariosLivres({
          tipo,
          ...(dia !== "" ? { dia } : {}),
          ...(diasAFrente !== undefined ? { dias_a_frente: diasAFrente } : {}),
        });

      case LISTAR_COMPROMISSOS_TOOL_NAME:
        return agenda.listarCompromissos({ ...(dia !== "" ? { dia } : {}) });

      case PREPARAR_AGENDAMENTO_TOOL_NAME: {
        // Pedir um preparo novo já invalida o anterior — mesmo que este seja
        // recusado ou ainda esteja esperando a agenda: o "sim" que vier depois
        // não pode valer para um resumo que a pessoa ouviu antes.
        this.agendaPendente = null;
        const pedido = ++this.preparosPedidos;
        const preparo = await agenda.preparar({
          tipo,
          hora: lerTexto(args.hora),
          ...(dia !== "" ? { dia } : {}),
          ...(diasAFrente !== undefined ? { dias_a_frente: diasAFrente } : {}),
          ...(args.remarcar === true ? { remarcar: true } : {}),
        });
        if ("recusa" in preparo) return preparo.recusa;
        if (pedido !== this.preparosPedidos) {
          return "Esse pedido foi substituído por outro mais novo, e nada foi preparado com ele.";
        }

        const id = `prep-${++this.agendaSeq}`;
        // Um só preparo por ligação: o novo apaga o anterior e desarma a trava.
        this.agendaPendente = {
          id,
          operacao: preparo.operacao,
          args: preparo.args,
          resumo: preparo.resumo,
          horario: preparo.horario,
          releituras: 0,
          pedidoEmVoo: null,
          cortesNoPedido: this.cortesDeFala,
          falasNaLeitura: null,
          aguardandoFimDoAudio: false,
          releituraPendente: false,
        };
        return {
          texto:
            `${preparo.resumo} ` +
            `Leia isso à pessoa e pergunte se pode confirmar; se ela disser sim, chame "${CONFIRMAR_AGENDAMENTO_TOOL_NAME}" ` +
            `com o código ${id} — não diga o código em voz alta.`,
          pedido: { tipo: "leitura", id },
        };
      }

      case CONFIRMAR_AGENDAMENTO_TOOL_NAME: {
        const id = lerTexto(args.id);
        const pendente = this.agendaPendente;
        if (!pendente || pendente.id !== id) {
          // Código desconhecido (inventado, de outra ligação ou já usado):
          // NADA é escrito. Uma preparação = uma confirmação: o código sai do
          // mapa ANTES da escrita, então repetir a chamada não marca duas vezes.
          return "Não tenho nada preparado com esse código, e nada foi marcado. Posso olhar os horários de novo.";
        }
        if (pendente.falasNaLeitura === null || this.falasDoCliente <= pendente.falasNaLeitura) {
          // O resumo ainda não terminou de ser dito (ou foi cortado pela fala
          // da pessoa), ou ela não falou depois dele. O preparo FICA: a resposta
          // a esta recusa vai marcada como LEITURA e leva o resumo inteiro, e
          // depois do sim dela o mesmo código confirma. Conta no teto de
          // releituras; passou dele, o preparo é descartado.
          if (pendente.releituras >= MAX_RELEITURAS_POR_PREPARO) {
            this.agendaPendente = null;
            return {
              texto:
                "Nada foi marcado e o preparo foi descartado: alguém da equipe vai confirmar o horário com a pessoa.",
              pedido: { tipo: "desistencia" },
            };
          }
          pendente.releituras += 1;
          // Só some quando a resposta marcada for criada (`response.created`).
          pendente.releituraPendente = true;
          return {
            texto:
              `Nada foi marcado: a pessoa ainda não ouviu o resumo inteiro e respondeu. Leia de novo, por inteiro: ${pendente.resumo} ` +
              `Pergunte se pode confirmar e só chame "${CONFIRMAR_AGENDAMENTO_TOOL_NAME}" depois que ela disser sim.`,
            pedido: { tipo: "leitura", id: pendente.id },
          };
        }
        this.agendaPendente = null;
        return agenda.executar(pendente.operacao, pendente.args);
      }

      default:
        return "Não consegui usar a agenda agora. Diga que vai verificar.";
    }
  }

  private outboundFramesLogged = false;

  /** NÃO escreve direto — só enfileira. Quem escreve é o pacer (pumpOutboundQueue), um frame por tick de 20ms. */
  private sendAudioToAsterisk(
    ulawChunk: Buffer,
    origem: { itemId: string | null; responseId: string | null; contentIndex: number },
  ) {
    if (!this.outboundFramesLogged) {
      this.outboundFramesLogged = true;
      console.info(`[audiosocket] call=${this.ctx.callId} primeiro trecho de resposta enfileirado (pacing a 20ms/frame)`);
    }
    const pcm = ulawToPcm16(ulawChunk);
    const inicio = this.bytesEnfileirados;
    this.bytesEnfileirados += pcm.length;
    this.outboundQueue = Buffer.concat([this.outboundQueue, pcm]);
    // Onde cada item começa e termina na contagem: é o que o truncate precisa.
    if (origem.itemId && origem.responseId) {
      const ultimo = this.itensNaFila.at(-1);
      if (ultimo && ultimo.itemId === origem.itemId) ultimo.fim = this.bytesEnfileirados;
      else
        this.itensNaFila.push({
          itemId: origem.itemId,
          responseId: origem.responseId,
          contentIndex: origem.contentIndex,
          inicio,
          fim: this.bytesEnfileirados,
        });
    }
  }

  close() {
    if (this.pacerTimer) clearInterval(this.pacerTimer);
    if (this.durationTimer) clearTimeout(this.durationTimer);
    // O preparo morre com a ligação: código de uma chamada nunca confirma em outra.
    this.agendaPendente = null;
    this.realtimeWs.close();
    if (!this.socket.destroyed) this.socket.end();
  }
}
