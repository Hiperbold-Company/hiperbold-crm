/**
 * A AGENDA NA LIGAÇÃO (#4221) — o que o agente de VOZ passa a poder fazer.
 *
 * O agente de texto já marcava consulta pelo MCP; a voz não tinha nenhuma
 * ferramenta de agenda. Aqui os cinco nomes são oferecidos ao modelo, a
 * escrita acontece em DOIS PASSOS (preparar → confirmar) e o que volta para o
 * modelo é TEXTO curto — nunca JSON, nunca UUID.
 *
 * Os casos:
 * (a) com `ctx.agenda`, as cinco são declaradas e a instrução entra;
 * (b) sem `ctx.agenda`, nenhuma aparece — nem a instrução;
 * (c) confirmar com código desconhecido é RECUSADO e a escrita não é chamada;
 * (d) preparar + confirmar executa a marcação e o texto não tem UUID/JSON;
 * (e) preparar de REMARCAR executa remarcar, não marcar;
 * (f) `organization_id` nos argumentos não é encaminhado (a org é a da ligação);
 * (g) confirmar SEM a pessoa ter falado depois do resumo não grava — e a
 *     ligação que termina sem resposta não grava nada;
 * (h) o fio (`index.ts`): sem `config.agenda_na_ligacao`, a ligação não recebe
 *     ferramenta de agenda nenhuma — e na RECEBIDA, só contato que já existia
 *     antes da ligação ganha agenda;
 * (i) a trava do "sim" só arma no `response.done` da resposta que LEU o resumo;
 * (j) um só preparo por ligação: o novo apaga o anterior;
 * (k) PEDIR um preparo novo já desarma o anterior — recusado ou ainda pendente;
 * (l) a trava só arma quando o áudio da leitura terminou de TOCAR (fila de
 *     saída vazia no pacer), não quando a OpenAI terminou de gerá-lo;
 * (m) o fio: só `direction === "outbound"` libera sem a marca de contato antigo.
 *
 * SABOTAGEM:
 * - fazer `confirmar_agendamento` executar mesmo com código desconhecido
 *   (ex.: cair num preparo padrão) derruba (c);
 * - espalhar `args` cru para a agenda (`...args`) derruba (f);
 * - tirar a conferência `falasDoCliente <= falasNaLeitura` derruba (g);
 * - armar a trava no preparo (e não no `response.done` da leitura) derruba (i);
 * - voltar a guardar vários preparos derruba (j);
 * - tirar `contatoJaExistia` da condição da agenda derruba (h);
 * - zerar o preparo só depois do `await agenda.preparar` derruba (k);
 * - armar a trava no `response.done` com a fila ainda cheia derruba (l);
 * - voltar a "tudo que não é inbound libera" derruba (m).
 */
import { EventEmitter } from "node:events";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type * as LimitesDaVoz from "@/lib/ai/voz/limites-da-voz";
import type * as ModuloDaAgenda from "./agenda-da-voz";

const fakes = vi.hoisted(() => ({
  ultimoWs: null as (EventEmitter & { send: ReturnType<typeof vi.fn>; readyState: number }) | null,
  agendaNaLigacao: false,
  desligadasFalha: false,
  agendaMontada: [] as unknown[],
  contato: { id: "contato-1", is_blocked: false, is_personal: false, existia_antes: true } as Record<string, unknown>,
  direcao: "inbound" as string,
}));

// Só para o fio (h): `handleAudioSocketConnection` lê a linha de voice_calls e
// o agente de voz. A ponte, nos demais casos, não toca em nada disto.
vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => ({
    from: () => {
      const consulta = {
        select: () => consulta,
        update: () => consulta,
        eq: () => consulta,
        in: () => consulta,
        insert: () => consulta,
        single: async () => ({
          data: { id: "chamada-1", organization_id: "org-1", contact_id: "contato-1", direction: fakes.direcao },
          error: null,
        }),
        maybeSingle: async () => ({ data: { status: "active" }, error: null }),
        then: (ok: (r: unknown) => unknown) =>
          Promise.resolve({ data: [{ id: "chamada-1" }], error: null }).then(ok),
      };
      return consulta;
    },
    rpc: () => ({
      single: async () => ({
        data: { organization_id: "org-1", routing_mode: "ai", default_ai_agent_id: null, fallback_user_id: null },
        error: null,
      }),
    }),
  }),
}));
vi.mock("@/lib/voip/resolve-caller", () => ({
  resolveOrCreateCallerContact: async () => fakes.contato,
}));
vi.mock("@/lib/leads/nascimento-do-lead", () => ({
  garantirLeadDaConversa: async () => ({ criado: false, motivo: "ja_existe" }),
}));
vi.mock("@/lib/voip/ariClient", () => ({
  connectAriEvents: () => undefined,
  hangupChannel: () => undefined,
  setChannelVariable: () => undefined,
  continueDialplan: () => undefined,
}));
vi.mock("@/lib/ai/agents", () => ({
  getActiveVoiceAgent: async () => ({
    id: "agente-1",
    systemPrompt: "Você é a Ana.",
    voice: "marin",
    voiceSpeed: 1,
    apiKey: "k",
    agendaNaLigacao: fakes.agendaNaLigacao,
  }),
}));
vi.mock("@/lib/ai/knowledge/busca", () => ({
  buscarConhecimento: async () => ({ trechos: [] }),
  resolverAcervoDoAgente: async () => [],
}));
vi.mock("@/lib/organizacao/operante", () => ({ ehOperante: () => true }));
// O que o fork pôs antes da sessão paga (modo leitura e teto de custo/duração)
// libera a ligação aqui: o fio medido é o da agenda.
vi.mock("@/lib/billing/assinatura/modo-leitura", () => ({ contaEmModoLeitura: async () => false }));
vi.mock("@/lib/ai/voz/limites-da-voz", async (original) => ({
  ...(await original<typeof LimitesDaVoz>()),
  verificarAtendimentoDaVoz: async () => ({ atender: true, maxMs: 10 * 60 * 1000 }),
}));
vi.mock("@/lib/ai/ferramentas/desligadas", () => ({
  lerFerramentasDesligadas: async () => {
    if (fakes.desligadasFalha) throw new Error("ai_tools_desligadas: falhou");
    return new Set(["crm_book_appointment"]);
  },
}));
vi.mock("./agenda-da-voz", async (original) => {
  const real = await original<typeof ModuloDaAgenda>();
  return {
    ...real,
    montarAgendaDaVoz: (entrada: Parameters<typeof real.montarAgendaDaVoz>[0]) => {
      fakes.agendaMontada.push(entrada);
      return real.montarAgendaDaVoz(entrada);
    },
  };
});
vi.mock("@/lib/ai/usage/registrar-chamada", () => ({
  registrarChamadaDeIa: async () => undefined,
}));

// WebSocket de brinquedo: nenhum byte sai para a OpenAI.
vi.mock("ws", async () => {
  const { EventEmitter: Emissor } = await import("node:events");
  class FakeWs extends Emissor {
    static OPEN = 1;
    readyState = 1;
    send = vi.fn();
    close = vi.fn();
    constructor() {
      super();
      fakes.ultimoWs = this as never;
    }
  }
  return { default: FakeWs };
});

import type { AgendaDaVoz, PreparoDaVoz, RecusaDaVoz } from "./agenda-da-voz";
import { AudioSocketCallBridge } from "./audioSocketBridge";
import { handleAudioSocketConnection, handleStasisStart, marcarContatoQueJaExistia } from "./index";

const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;

function socketDeBrinquedo() {
  const s = new EventEmitter() as EventEmitter & Record<string, unknown>;
  s.setNoDelay = vi.fn();
  s.write = vi.fn();
  s.end = vi.fn();
  s.destroy = vi.fn();
  s.destroyed = false;
  return s;
}

/** A agenda de brinquedo: registra o que foi chamado e devolve fala pronta. */
function agendaFalsa() {
  return {
    listarTipos: vi.fn(async () => "Os atendimentos são: Consulta inicial, 30 minutos e Retorno, 15 minutos."),
    horariosLivres: vi.fn(
      async () => "Tenho segunda-feira, 10 de novembro, às 14 horas e terça-feira, 11 de novembro, às 9 horas.",
    ),
    listarCompromissos: vi.fn(async () => "Você tem Consulta inicial em segunda-feira, 10 de novembro, às 14 horas."),
    preparar: vi.fn(
      async (_args?: unknown): Promise<PreparoDaVoz | RecusaDaVoz> => ({
        operacao: "marcar",
        args: { event_type_slug: "consulta-inicial", starts_at: "2026-11-10T17:00:00.000Z" },
        resumo: "Consulta inicial, segunda-feira, 10 de novembro, às 14 horas.",
        horario: { dia: 10, mes: 11, hora: 14, minuto: 0, diaDaSemana: 1 },
      }),
    ),
    executar: vi.fn(async () => "Pronto: marquei segunda-feira, 10 de novembro, às 14 horas."),
  };
}

/** Os `type` enviados à OpenAI, na ordem. */
function enviados(): string[] {
  return fakes.ultimoWs!.send.mock.calls.map(
    (c) => (JSON.parse(c[0] as string) as { type: string }).type,
  );
}

function sessao(): { instructions: string; tools: Array<{ name: string }> } {
  const bruto = fakes.ultimoWs!.send.mock.calls
    .map((c) => JSON.parse(c[0] as string) as { type: string; session?: unknown })
    .find((e) => e.type === "session.update");
  return (bruto as { session: { instructions: string; tools: Array<{ name: string }> } }).session;
}

function nomesDasTools(): string[] {
  return (sessao().tools ?? []).map((t) => t.name);
}

/** O `output` devolvido ao modelo para um `call_id`, quando chegar. */
async function outputDe(callId: string): Promise<string> {
  await vi.waitFor(() => {
    const achou = fakes.ultimoWs!.send.mock.calls.some((c) => {
      const e = JSON.parse(c[0] as string) as {
        type: string;
        item?: { call_id?: string; output?: string };
      };
      return e.type === "conversation.item.create" && e.item?.call_id === callId;
    });
    expect(achou).toBe(true);
  });
  const evento = fakes.ultimoWs!.send.mock.calls
    .map(
      (c) =>
        JSON.parse(c[0] as string) as {
          type: string;
          item?: { call_id?: string; output?: string };
        },
    )
    .filter((e) => e.type === "conversation.item.create" && e.item?.call_id === callId)
    .at(-1)!;
  return evento.item!.output!;
}

/** Dispara uma function call completa (item + argumentos), como a API faz. */
function chamarTool(nome: string, callId: string, args: unknown) {
  fakes.ultimoWs!.emit(
    "message",
    JSON.stringify({
      type: "response.output_item.added",
      item: { type: "function_call", call_id: callId, name: nome },
    }),
  );
  fakes.ultimoWs!.emit(
    "message",
    JSON.stringify({
      type: "response.function_call_arguments.done",
      call_id: callId,
      arguments: JSON.stringify(args),
    }),
  );
}

/**
 * O modelo terminou de LER o resumo: a resposta criada depois do preparo
 * começa e termina falando. `status`/`output` como a Realtime API manda.
 */
let seqDaResposta = 0;
/** O que o modelo diz quando lê o resumo padrão da agenda de brinquedo — literal, não copiado do pedido. */
const TRANSCRICAO_PADRAO = "Consulta inicial, segunda-feira, 10 de novembro, às 14 horas. Posso confirmar?";
function respostaDoModelo(
  opcoes: {
    status?: string;
    falou?: boolean;
    semMarca?: boolean;
    transcricao?: string | null;
    semCreated?: boolean;
    /** O que acontece entre o `response.created` e o fim da resposta (fala da pessoa, áudio). */
    antesDoDone?: () => void;
  } = {},
) {
  const id = `resp-${++seqDaResposta}`;
  const metadata = opcoes.semMarca ? null : marcaDaUltimaLeitura();
  if (!opcoes.semCreated) {
    fakes.ultimoWs!.emit("message", JSON.stringify({ type: "response.created", response: { id, metadata } }));
  }
  opcoes.antesDoDone?.();
  const transcricao = opcoes.transcricao === undefined ? TRANSCRICAO_PADRAO : opcoes.transcricao;
  if (transcricao !== null && opcoes.falou !== false) transcricaoDaResposta(id, transcricao);
  fakes.ultimoWs!.emit(
    "message",
    JSON.stringify({
      type: "response.done",
      response: {
        id,
        status: opcoes.status ?? "completed",
        output: opcoes.falou === false ? [] : [{ type: "message" }],
        metadata,
      },
    }),
  );
}

/**
 * O `metadata` do último `response.create` MARCADO que o bridge mandou — o
 * servidor o devolve no `response.done` da resposta que ele gerou (guia
 * "Realtime conversations" da OpenAI). É assim que a leitura é reconhecida.
 */
function marcaDaUltimaLeitura(): Record<string, string> | null {
  const marcados = fakes.ultimoWs!.send.mock.calls
    .map((c) => JSON.parse(c[0] as string) as { type: string; response?: { metadata?: Record<string, string> } })
    .filter((e) => e.type === "response.create" && e.response?.metadata);
  return marcados.at(-1)?.response?.metadata ?? null;
}
const leituraDoResumo = (transcricao?: string) => respostaDoModelo({ transcricao });

/** A transcrição do áudio que uma resposta falou (`response.output_audio_transcript.done`). */
function transcricaoDaResposta(responseId: string, transcript: string) {
  fakes.ultimoWs!.emit(
    "message",
    JSON.stringify({
      type: "response.output_audio_transcript.done",
      response_id: responseId,
      item_id: `item-${responseId}`,
      output_index: 0,
      content_index: 0,
      transcript,
    }),
  );
}

/** A pessoa terminou de falar (o VAD fechou o turno dela). */
function falaDoCliente() {
  fakes.ultimoWs!.emit("message", JSON.stringify({ type: "input_audio_buffer.committed", item_id: "item-x" }));
}

async function abrirSessao() {
  fakes.ultimoWs!.emit("open");
  await vi.waitFor(() => expect(enviados()).toContain("session.update"));
  await new Promise((r) => setTimeout(r, 0));
}

let ponte: AudioSocketCallBridge | null = null;
let socketDaPonte: ReturnType<typeof socketDeBrinquedo> | null = null;

function abrirPonte(agenda?: AgendaDaVoz, onCallEnded: (reason?: string) => void = () => {}) {
  socketDaPonte = socketDeBrinquedo();
  ponte = new AudioSocketCallBridge(socketDaPonte as never, {
    callId: "call1",
    organizationId: "org-da-ligacao",
    agentInstructions: "Você é a Ana.",
    voice: "marin",
    voiceSpeed: 1,
    voiceModel: "gpt-realtime",
    onTranscriptTurn: () => {},
    onCallEnded,
    knowledgeSourceIdsPromise: Promise.resolve([]),
    searchKnowledge: async () => ({ trechos: [] }),
    ...(agenda ? { agenda } : {}),
  });
}

beforeEach(() => {
  fakes.ultimoWs = null;
  fakes.agendaNaLigacao = false;
  fakes.direcao = "inbound";
});

afterEach(() => {
  ponte?.close();
  ponte = null;
});

describe("(a) com agenda injetada", () => {
  it("declara as cinco tools de agenda e a instrução entra na sessão", async () => {
    abrirPonte(agendaFalsa());
    await abrirSessao();

    expect(nomesDasTools()).toEqual(
      expect.arrayContaining([
        "encerrar_chamada",
        "listar_tipos_de_atendimento",
        "achar_horario_livre",
        "listar_compromissos",
        "preparar_agendamento",
        "confirmar_agendamento",
      ]),
    );
    expect(sessao().instructions).toContain("cuida da agenda da empresa");
    expect(sessao().instructions).toContain("PERGUNTE se pode confirmar");
  });
});

describe("(b) sem agenda injetada", () => {
  it("não declara nenhuma das cinco e não manda a instrução", async () => {
    abrirPonte(undefined);
    await abrirSessao();

    const nomes = nomesDasTools();
    expect(nomes).toEqual(["encerrar_chamada"]);
    expect(nomes).not.toContain("preparar_agendamento");
    expect(sessao().instructions).not.toContain("cuida da agenda da empresa");
  });
});

describe("(c) confirmar sem preparo", () => {
  it("código desconhecido é recusado e a escrita NÃO é chamada", async () => {
    const agenda = agendaFalsa();
    abrirPonte(agenda);
    await abrirSessao();

    // O caso só existe se a tool existir: é esta a asserção que fica vermelha
    // antes do conserto.
    expect(nomesDasTools()).toContain("confirmar_agendamento");

    chamarTool("confirmar_agendamento", "call-c", { id: "prep-99" });
    const output = await outputDe("call-c");

    expect(output).toMatch(/nada foi marcado/i);
    expect(agenda.executar).not.toHaveBeenCalled();
    expect(agenda.preparar).not.toHaveBeenCalled();
  });
});

describe("(d) preparar e confirmar", () => {
  it("marca no segundo passo e devolve texto curto, sem UUID e sem JSON", async () => {
    const agenda = agendaFalsa();
    abrirPonte(agenda);
    await abrirSessao();

    chamarTool("preparar_agendamento", "call-p", {
      tipo: "consulta-inicial",
      hora: "14:00",
      dias_a_frente: 7,
    });
    const preparo = await outputDe("call-p");

    expect(agenda.preparar).toHaveBeenCalledWith({
      tipo: "consulta-inicial",
      hora: "14:00",
      dias_a_frente: 7,
    });
    // Preparar NÃO escreve.
    expect(agenda.executar).not.toHaveBeenCalled();
    expect(preparo).toContain("Consulta inicial, segunda-feira, 10 de novembro, às 14 horas.");
    expect(preparo).toMatch(/pergunte se pode confirmar/i);

    const codigo = /prep-\d+/.exec(preparo)?.[0];
    expect(codigo).toBeTruthy();

    leituraDoResumo();
    falaDoCliente(); // "pode, sim"
    chamarTool("confirmar_agendamento", "call-q", { id: codigo });
    const confirmacao = await outputDe("call-q");

    expect(agenda.executar).toHaveBeenCalledTimes(1);
    expect(agenda.executar).toHaveBeenCalledWith("marcar", {
      event_type_slug: "consulta-inicial",
      starts_at: "2026-11-10T17:00:00.000Z",
    });
    expect(confirmacao).not.toMatch(UUID);
    expect(confirmacao).not.toContain("{");
    expect(confirmacao.split(/(?<=[.!?])\s+/).length).toBeLessThanOrEqual(2);
  });

  it("o mesmo código não confirma duas vezes", async () => {
    const agenda = agendaFalsa();
    abrirPonte(agenda);
    await abrirSessao();

    chamarTool("preparar_agendamento", "call-p", { tipo: "consulta-inicial", hora: "14:00" });
    const codigo = /prep-\d+/.exec(await outputDe("call-p"))?.[0];

    leituraDoResumo();
    falaDoCliente();
    chamarTool("confirmar_agendamento", "call-q", { id: codigo });
    await outputDe("call-q");
    chamarTool("confirmar_agendamento", "call-r", { id: codigo });
    const segunda = await outputDe("call-r");

    expect(agenda.executar).toHaveBeenCalledTimes(1);
    expect(segunda).toMatch(/nada foi marcado/i);
  });
});

describe("(e) remarcar", () => {
  it("preparo de remarcar executa remarcar, nunca marcar", async () => {
    const agenda = agendaFalsa();
    agenda.preparar.mockResolvedValueOnce({
      operacao: "remarcar",
      args: { appointment_id: "3f0c1b7a-2d7e-4c1f-9a55-8f0f2f9e1d10", new_starts_at: "2026-11-11T12:00:00.000Z" },
      resumo: "Remarcar Consulta inicial, de segunda-feira, 10 de novembro, às 14 horas, para terça-feira, 11 de novembro, às 9 horas.",
      horario: { dia: 11, mes: 11, hora: 9, minuto: 0, diaDaSemana: 2 },
    });
    abrirPonte(agenda);
    await abrirSessao();

    chamarTool("preparar_agendamento", "call-p", {
      tipo: "consulta-inicial",
      hora: "09:00",
      dia: "2026-11-11",
      remarcar: true,
    });
    const preparo = await outputDe("call-p");
    expect(preparo).toContain("Remarcar");
    expect(preparo).not.toMatch(UUID);

    const codigo = /prep-\d+/.exec(preparo)?.[0];
    leituraDoResumo(
      "Remarcar Consulta inicial, de segunda-feira, 10 de novembro, às 14 horas, para terça-feira, 11 de novembro, às 9 horas. Posso?",
    );
    falaDoCliente();
    chamarTool("confirmar_agendamento", "call-q", { id: codigo });
    await outputDe("call-q");

    expect(agenda.executar).toHaveBeenCalledWith("remarcar", {
      appointment_id: "3f0c1b7a-2d7e-4c1f-9a55-8f0f2f9e1d10",
      new_starts_at: "2026-11-11T12:00:00.000Z",
    });
    expect(agenda.executar).not.toHaveBeenCalledWith("marcar", expect.anything());
  });
});

describe("(f) organização nos argumentos", () => {
  it("organization_id de outra org não é encaminhado — a org é a da ligação", async () => {
    const agenda = agendaFalsa();
    abrirPonte(agenda);
    await abrirSessao();

    chamarTool("preparar_agendamento", "call-p", {
      tipo: "consulta-inicial",
      hora: "14:00",
      organization_id: "org-intrusa",
      org_id: "org-intrusa",
      supabase: { from: "nao-deveria-chegar" },
    });
    await outputDe("call-p");

    const recebido = agenda.preparar.mock.calls[0]![0] as unknown as Record<string, unknown>;
    expect(recebido).toEqual({ tipo: "consulta-inicial", hora: "14:00" });
    expect(recebido).not.toHaveProperty("organization_id");
    expect(recebido).not.toHaveProperty("org_id");
    expect(recebido).not.toHaveProperty("supabase");

    chamarTool("achar_horario_livre", "call-h", {
      tipo: "consulta-inicial",
      organization_id: "org-intrusa",
    });
    await outputDe("call-h");
    expect(agenda.horariosLivres).toHaveBeenCalledWith({ tipo: "consulta-inicial" });
  });
});

describe("(g) sem o sim da pessoa, nada é gravado", () => {
  it("confirmar logo depois do preparo, sem a pessoa falar, é recusado — e o mesmo código vale depois do sim", async () => {
    const agenda = agendaFalsa();
    abrirPonte(agenda);
    await abrirSessao();

    falaDoCliente(); // o pedido ("quero segunda às 14h") veio ANTES do preparo: não conta
    chamarTool("preparar_agendamento", "call-p", { tipo: "consulta-inicial", hora: "14:00" });
    const codigo = /prep-\d+/.exec(await outputDe("call-p"))?.[0];

    chamarTool("confirmar_agendamento", "call-q", { id: codigo });
    const semResposta = await outputDe("call-q");

    expect(semResposta).toMatch(/nada foi marcado/i);
    expect(agenda.executar).not.toHaveBeenCalled();

    leituraDoResumo();
    falaDoCliente(); // "pode, sim"
    chamarTool("confirmar_agendamento", "call-r", { id: codigo });
    await outputDe("call-r");

    expect(agenda.executar).toHaveBeenCalledTimes(1);
  });

  it("a ligação termina depois do preparo, sem confirmação: nada é gravado", async () => {
    const agenda = agendaFalsa();
    abrirPonte(agenda);
    await abrirSessao();

    chamarTool("preparar_agendamento", "call-p", { tipo: "consulta-inicial", hora: "14:00" });
    await outputDe("call-p");
    falaDoCliente(); // "deixa eu ver e te ligo"
    ponte!.close();
    ponte = null;

    expect(agenda.preparar).toHaveBeenCalledTimes(1);
    expect(agenda.executar).not.toHaveBeenCalled();
  });
});

describe("(h) o fio: a opção da aba Voz decide", () => {
  async function toolsDaLigacao(): Promise<string[]> {
    const socket = socketDeBrinquedo();
    await handleAudioSocketConnection(socket as never, "uuid-1", Buffer.alloc(0));
    await abrirSessao();
    return nomesDasTools();
  }

  it("desligada (padrão): nenhuma ferramenta de agenda, nem de consulta, mesmo com contato", async () => {
    fakes.agendaNaLigacao = false;
    const nomes = await toolsDaLigacao();

    expect(nomes).toContain("encerrar_chamada");
    for (const n of ["listar_tipos_de_atendimento", "achar_horario_livre", "listar_compromissos", "preparar_agendamento", "confirmar_agendamento"]) {
      expect(nomes).not.toContain(n);
    }
    expect(sessao().instructions).not.toContain("cuida da agenda da empresa");
  });

  it("ligada: a ligação com contato recebe as cinco", async () => {
    fakes.agendaNaLigacao = true;
    fakes.desligadasFalha = false;
    fakes.agendaMontada.length = 0;
    marcarContatoQueJaExistia("chamada-1"); // o contato já estava no cadastro antes de ligar
    expect(await toolsDaLigacao()).toEqual(
      expect.arrayContaining(["achar_horario_livre", "preparar_agendamento", "confirmar_agendamento"]),
    );
    // Organização e contato da LINHA de voice_calls; desligadas lidas da organização.
    expect(fakes.agendaMontada).toHaveLength(1);
    const entrada = fakes.agendaMontada[0] as {
      organizationId: string;
      contactId: string;
      agentId: string;
      ferramentasDesligadas: ReadonlySet<string>;
    };
    expect(entrada.organizationId).toBe("org-1");
    expect(entrada.contactId).toBe("contato-1");
    expect(entrada.agentId).toBe("agente-1");
    expect(entrada.ferramentasDesligadas.has("crm_book_appointment")).toBe(true);
  });

  it("ligada, mas o contato da RECEBIDA não foi marcado como antigo: nenhuma ferramenta de agenda", async () => {
    fakes.agendaNaLigacao = true;
    fakes.desligadasFalha = false;
    fakes.agendaMontada.length = 0;
    const nomes = await toolsDaLigacao();

    expect(nomes).toContain("encerrar_chamada");
    expect(nomes).not.toContain("preparar_agendamento");
    expect(nomes).not.toContain("listar_compromissos");
    expect(fakes.agendaMontada).toHaveLength(0);
  });

  it("de ponta a ponta: número que JÁ estava no cadastro ganha agenda; número que virou contato agora, não", async () => {
    fakes.agendaNaLigacao = true;
    fakes.desligadasFalha = false;
    const entrada = {
      type: "StasisStart",
      channel: { id: "canal-1", dialplan: { exten: "5511999999999" }, caller: { number: "+5532984793302" } },
    };

    fakes.contato = { id: "contato-1", is_blocked: false, is_personal: false, existia_antes: true };
    await handleStasisStart(entrada as never);
    expect(await toolsDaLigacao()).toContain("preparar_agendamento");

    fakes.contato = { id: "contato-1", is_blocked: false, is_personal: false, existia_antes: false };
    await handleStasisStart(entrada as never);
    const nomes = await toolsDaLigacao();
    expect(nomes).toContain("encerrar_chamada");
    expect(nomes).not.toContain("preparar_agendamento");
    expect(nomes).not.toContain("listar_compromissos");
  });

  it("ligada, mas a leitura das ferramentas desligadas falha: a agenda não é oferecida", async () => {
    fakes.agendaNaLigacao = true;
    fakes.desligadasFalha = true;
    marcarContatoQueJaExistia("chamada-1");
    const nomes = await toolsDaLigacao();
    fakes.desligadasFalha = false;

    expect(nomes).toContain("encerrar_chamada");
    expect(nomes).not.toContain("preparar_agendamento");
    expect(nomes).not.toContain("achar_horario_livre");
  });
});

describe("(i) a trava do sim só arma depois de o resumo terminar de ser dito", () => {
  async function prepararNaPonte() {
    const agenda = agendaFalsa();
    abrirPonte(agenda);
    await abrirSessao();
    // A resposta que CHAMOU o preparo começou antes dele…
    fakes.ultimoWs!.emit("message", JSON.stringify({ type: "response.created", response: { id: "resp-da-tool" } }));
    chamarTool("preparar_agendamento", "call-p", { tipo: "consulta-inicial", hora: "14:00" });
    const codigo = /prep-\d+/.exec(await outputDe("call-p"))?.[0];
    return { agenda, codigo };
  }

  it("o fim da resposta que chamou a ferramenta não arma, e fala durante a leitura não conta", async () => {
    const { agenda, codigo } = await prepararNaPonte();
    // …e termina DEPOIS do preparo guardado: não é a leitura.
    fakes.ultimoWs!.emit(
      "message",
      JSON.stringify({ type: "response.done", response: { id: "resp-da-tool", status: "completed", output: [{ type: "message" }] } }),
    );
    falaDoCliente();
    chamarTool("confirmar_agendamento", "call-q", { id: codigo });
    expect(await outputDe("call-q")).toMatch(/nada foi marcado/i);

    // A leitura começa; a pessoa fala POR CIMA (antes do done) — não conta.
    fakes.ultimoWs!.emit("message", JSON.stringify({ type: "response.created", response: { id: "resp-leitura" } }));
    falaDoCliente();
    transcricaoDaResposta("resp-leitura", TRANSCRICAO_PADRAO);
    fakes.ultimoWs!.emit(
      "message",
      JSON.stringify({
        type: "response.done",
        response: { id: "resp-leitura", status: "completed", output: [{ type: "message" }], metadata: marcaDaUltimaLeitura() },
      }),
    );
    chamarTool("confirmar_agendamento", "call-r", { id: codigo });
    expect(await outputDe("call-r")).toMatch(/nada foi marcado/i);
    expect(agenda.executar).not.toHaveBeenCalled();

    falaDoCliente(); // o sim, depois do resumo inteiro
    chamarTool("confirmar_agendamento", "call-s", { id: codigo });
    await outputDe("call-s");
    expect(agenda.executar).toHaveBeenCalledTimes(1);
  });

  it("leitura interrompida não arma; a releitura completa arma", async () => {
    const { agenda, codigo } = await prepararNaPonte();
    respostaDoModelo({ status: "cancelled" });
    falaDoCliente();
    chamarTool("confirmar_agendamento", "call-q", { id: codigo });
    expect(await outputDe("call-q")).toMatch(/nada foi marcado/i);

    respostaDoModelo({ falou: false }); // resposta sem fala também não arma
    falaDoCliente();
    chamarTool("confirmar_agendamento", "call-r", { id: codigo });
    expect(await outputDe("call-r")).toMatch(/nada foi marcado/i);
    expect(agenda.executar).not.toHaveBeenCalled();

    leituraDoResumo();
    falaDoCliente();
    chamarTool("confirmar_agendamento", "call-s", { id: codigo });
    await outputDe("call-s");
    expect(agenda.executar).toHaveBeenCalledTimes(1);
  });
});

describe("(j) um só preparo por ligação", () => {
  it("preparo novo apaga o anterior: o código velho não confirma mais", async () => {
    const agenda = agendaFalsa();
    abrirPonte(agenda);
    await abrirSessao();

    chamarTool("preparar_agendamento", "call-p1", { tipo: "consulta-inicial", hora: "14:00" });
    const velho = /prep-\d+/.exec(await outputDe("call-p1"))?.[0];
    leituraDoResumo();
    falaDoCliente();

    agenda.preparar.mockResolvedValueOnce({
      operacao: "marcar",
      args: { event_type_slug: "retorno", starts_at: "2026-11-11T12:00:00.000Z" },
      resumo: "Retorno, terça-feira, 11 de novembro, às 9 horas.",
      horario: { dia: 11, mes: 11, hora: 9, minuto: 0, diaDaSemana: 2 },
    });
    chamarTool("preparar_agendamento", "call-p2", { tipo: "retorno", hora: "09:00" });
    const novo = /prep-\d+/.exec(await outputDe("call-p2"))?.[0];
    expect(novo).not.toBe(velho);

    // O novo preparo começou desarmado: a fala de antes dele não vale.
    chamarTool("confirmar_agendamento", "call-r", { id: novo });
    expect(await outputDe("call-r")).toMatch(/nada foi marcado/i);
    expect(agenda.executar).not.toHaveBeenCalled();

    leituraDoResumo("Retorno, terça-feira, 11 de novembro, às 9 horas. Posso confirmar?");
    falaDoCliente();
    // Com o novo lido e respondido, o código VELHO segue sem valer.
    chamarTool("confirmar_agendamento", "call-q", { id: velho });
    expect(await outputDe("call-q")).toMatch(/nada foi marcado/i);
    expect(agenda.executar).not.toHaveBeenCalled();

    chamarTool("confirmar_agendamento", "call-s", { id: novo });
    await outputDe("call-s");
    expect(agenda.executar).toHaveBeenCalledTimes(1);
    expect(agenda.executar).toHaveBeenCalledWith("marcar", {
      event_type_slug: "retorno",
      starts_at: "2026-11-11T12:00:00.000Z",
    });
  });
});

describe("(k) pedir um preparo novo já desarma o anterior", () => {
  async function prepararALidoERespondido() {
    const agenda = agendaFalsa();
    abrirPonte(agenda);
    await abrirSessao();
    chamarTool("preparar_agendamento", "call-a", { tipo: "consulta-inicial", hora: "14:00" });
    const codigoA = /prep-\d+/.exec(await outputDe("call-a"))?.[0];
    leituraDoResumo();
    falaDoCliente(); // a pessoa respondeu ao resumo de A
    return { agenda, codigoA };
  }

  it("preparo B recusado: o código de A não confirma mais e nada é gravado", async () => {
    const { agenda, codigoA } = await prepararALidoERespondido();

    agenda.preparar.mockResolvedValueOnce({ recusa: "Esse horário não está livre." });
    chamarTool("preparar_agendamento", "call-b", { tipo: "retorno", hora: "09:00" });
    expect(await outputDe("call-b")).toContain("Esse horário não está livre.");

    chamarTool("confirmar_agendamento", "call-q", { id: codigoA });
    expect(await outputDe("call-q")).toMatch(/nada foi marcado/i);
    expect(agenda.executar).not.toHaveBeenCalled();
  });

  it("enquanto o preparo B espera a agenda, o código de A é recusado", async () => {
    const { agenda, codigoA } = await prepararALidoERespondido();

    let soltarB: (v: PreparoDaVoz | RecusaDaVoz) => void = () => {};
    agenda.preparar.mockImplementationOnce(
      () => new Promise<PreparoDaVoz | RecusaDaVoz>((resolve) => (soltarB = resolve)),
    );
    chamarTool("preparar_agendamento", "call-b", { tipo: "retorno", hora: "09:00" });
    await vi.waitFor(() => expect(agenda.preparar).toHaveBeenCalledTimes(2));

    chamarTool("confirmar_agendamento", "call-q", { id: codigoA });
    expect(await outputDe("call-q")).toMatch(/nada foi marcado/i);
    expect(agenda.executar).not.toHaveBeenCalled();

    soltarB({ recusa: "Esse horário não está livre." });
    await outputDe("call-b");
    expect(agenda.executar).not.toHaveBeenCalled();
  });
});

describe("(l) a trava arma quando o resumo terminou de TOCAR, não de ser gerado", () => {
  it("response.done com a fila cheia não arma; fala depois que a fila esvaziou confirma", async () => {
    const agenda = agendaFalsa();
    abrirPonte(agenda);
    await abrirSessao();
    chamarTool("preparar_agendamento", "call-p", { tipo: "consulta-inicial", hora: "14:00" });
    const codigo = /prep-\d+/.exec(await outputDe("call-p"))?.[0];

    // A leitura: 100 quadros de 20 ms (2 s de áudio) gerados de uma vez.
    const QUADROS = 100;
    const escritasAntes = (socketDaPonte!.write as ReturnType<typeof vi.fn>).mock.calls.length;
    fakes.ultimoWs!.emit("message", JSON.stringify({ type: "response.created", response: { id: "resp-leitura" } }));
    fakes.ultimoWs!.emit(
      "message",
      JSON.stringify({
        type: "response.output_audio.delta",
        delta: Buffer.alloc(QUADROS * 160, 0xff).toString("base64"),
      }),
    );
    transcricaoDaResposta("resp-leitura", TRANSCRICAO_PADRAO);
    fakes.ultimoWs!.emit(
      "message",
      JSON.stringify({
        type: "response.done",
        response: { id: "resp-leitura", status: "completed", output: [{ type: "message" }], metadata: marcaDaUltimaLeitura() },
      }),
    );

    // O resumo ainda está tocando: a fala por cima não conta.
    falaDoCliente();
    chamarTool("confirmar_agendamento", "call-q", { id: codigo });
    expect(await outputDe("call-q")).toMatch(/nada foi marcado/i);
    expect(agenda.executar).not.toHaveBeenCalled();

    // O pacer tocou tudo — e mais um tique, em que a fila vazia arma a trava.
    await vi.waitFor(
      () =>
        expect((socketDaPonte!.write as ReturnType<typeof vi.fn>).mock.calls.length - escritasAntes).toBeGreaterThanOrEqual(QUADROS),
      { timeout: 15_000, interval: 50 },
    );
    await new Promise((r) => setTimeout(r, 100));

    // A fala que atravessou o áudio continua sem valer.
    chamarTool("confirmar_agendamento", "call-r", { id: codigo });
    expect(await outputDe("call-r")).toMatch(/nada foi marcado/i);
    expect(agenda.executar).not.toHaveBeenCalled();

    falaDoCliente(); // o sim, depois do resumo tocado
    chamarTool("confirmar_agendamento", "call-s", { id: codigo });
    await outputDe("call-s");
    expect(agenda.executar).toHaveBeenCalledTimes(1);
  }, 30_000);
});

describe("(m) o fio: só a ligação FEITA libera sem a marca de contato antigo", () => {
  async function toolsDaLigacao(): Promise<string[]> {
    const socket = socketDeBrinquedo();
    await handleAudioSocketConnection(socket as never, "uuid-1", Buffer.alloc(0));
    await abrirSessao();
    return nomesDasTools();
  }

  it("outbound: a agenda é oferecida sem marca", async () => {
    fakes.agendaNaLigacao = true;
    fakes.desligadasFalha = false;
    fakes.direcao = "outbound";
    expect(await toolsDaLigacao()).toContain("preparar_agendamento");
  });

  it("direção desconhecida, sem marca: nenhuma ferramenta de agenda", async () => {
    fakes.agendaNaLigacao = true;
    fakes.desligadasFalha = false;
    fakes.direcao = "desconhecida";
    const nomes = await toolsDaLigacao();
    expect(nomes).toContain("encerrar_chamada");
    expect(nomes).not.toContain("preparar_agendamento");
  });
});

/**
 * (n) FALA POR CIMA (barge-in). Na conexão por WebSocket quem toca o áudio é o
 * bridge: ao `input_audio_buffer.speech_started` ele para de tocar, descarta a
 * fila e manda `conversation.item.truncate` com o que de fato tocou. Na agenda,
 * a leitura cortada nunca arma a trava — nem pelo pacer (fila agora vazia),
 * nem pelo `response.done` tardio dela, nem por uma resposta curta do modelo.
 *
 * SABOTAGEM:
 * - não esvaziar a fila no `speech_started` derruba "esvazia a fila";
 * - esvaziar sem desarmar `aguardandoFimDoAudio` (o pacer arma com a fila
 *   vazia) derruba "resumo cortado + resposta curta + pode NÃO grava";
 * - voltar a aceitar como leitura a primeira resposta depois do preparo, sem
 *   o metadado, derruba o mesmo caso;
 * - aceitar o `response.done` completed de uma resposta cortada derruba
 *   "resposta cortada ainda gerando".
 */
describe("(n) fala por cima", () => {
  const escritas = () => (socketDaPonte!.write as ReturnType<typeof vi.fn>).mock.calls.length;

  function audioDoModelo(responseId: string, itemId: string, quadros: number) {
    fakes.ultimoWs!.emit(
      "message",
      JSON.stringify({
        type: "response.output_audio.delta",
        response_id: responseId,
        item_id: itemId,
        output_index: 0,
        content_index: 0,
        delta: Buffer.alloc(quadros * 160, 0xff).toString("base64"),
      }),
    );
  }
  const pessoaComecaAFalar = () =>
    fakes.ultimoWs!.emit("message", JSON.stringify({ type: "input_audio_buffer.speech_started", item_id: "item-u" }));
  const truncates = () =>
    fakes.ultimoWs!.send.mock.calls
      .map((c) => JSON.parse(c[0] as string) as { type: string; item_id?: string; content_index?: number; audio_end_ms?: number })
      .filter((e) => e.type === "conversation.item.truncate");

  it("esvazia a fila e trunca o item com o que de fato tocou", async () => {
    abrirPonte();
    await abrirSessao();
    const antes = escritas();
    audioDoModelo("resp-a", "item-a", 100);
    await vi.waitFor(() => expect(escritas() - antes).toBeGreaterThanOrEqual(3));

    pessoaComecaAFalar();
    const tocados = escritas() - antes;
    await new Promise((r) => setTimeout(r, 150));
    // Parou de tocar: no máximo o quadro que já estava saindo.
    expect(escritas() - antes).toBeLessThanOrEqual(tocados + 1);

    const [t] = truncates();
    expect(truncates()).toHaveLength(1);
    expect(t).toMatchObject({ item_id: "item-a", content_index: 0 });
    expect(t!.audio_end_ms).toBe(tocados * 20);
  });

  it("resumo cortado + resposta curta do modelo + \"pode\": NÃO grava, e o bridge pede a releitura marcada", async () => {
    const agenda = agendaFalsa();
    abrirPonte(agenda);
    await abrirSessao();
    chamarTool("preparar_agendamento", "call-p", { tipo: "consulta-inicial", hora: "14:00" });
    const codigo = /prep-\d+/.exec(await outputDe("call-p"))?.[0];

    // A leitura (marcada) foi gerada inteira, mas ainda está na fila tocando.
    audioDoModelo("resp-leitura", "item-l", 100);
    transcricaoDaResposta("resp-leitura", TRANSCRICAO_PADRAO);
    fakes.ultimoWs!.emit(
      "message",
      JSON.stringify({
        type: "response.done",
        response: { id: "resp-leitura", status: "completed", output: [{ type: "message" }], metadata: marcaDaUltimaLeitura() },
      }),
    );
    expect(marcaDaUltimaLeitura()).toEqual({ leitura_do_preparo: codigo });

    pessoaComecaAFalar(); // "espera, é presencial?"
    await new Promise((r) => setTimeout(r, 100)); // o pacer roda com a fila vazia
    falaDoCliente();
    const createsAntes = enviados().filter((t) => t === "response.create").length;
    respostaDoModelo({ semMarca: true }); // "É presencial, sim. Posso confirmar?"

    // O bridge pede a releitura: item de sistema com o resumo + response.create marcado.
    const novos = fakes.ultimoWs!.send.mock.calls
      .map((c) => JSON.parse(c[0] as string) as { type: string; item?: { role?: string; content?: Array<{ text?: string }> } })
      .filter((e) => e.type === "conversation.item.create" && e.item?.role === "system");
    expect(novos.at(-1)?.item?.content?.[0]?.text).toContain("Consulta inicial, segunda-feira, 10 de novembro, às 14 horas.");
    expect(enviados().filter((t) => t === "response.create").length).toBe(createsAntes + 1);
    expect(marcaDaUltimaLeitura()).toEqual({ leitura_do_preparo: codigo });

    falaDoCliente(); // "pode"
    chamarTool("confirmar_agendamento", "call-q", { id: codigo });
    const recusa = await outputDe("call-q");
    expect(recusa).toMatch(/nada foi marcado/i);
    expect(recusa).toContain("Consulta inicial, segunda-feira, 10 de novembro, às 14 horas.");
    expect(agenda.executar).not.toHaveBeenCalled();

    // A releitura completa, e a fala nova depois dela, gravam.
    leituraDoResumo();
    falaDoCliente();
    chamarTool("confirmar_agendamento", "call-r", { id: codigo });
    await outputDe("call-r");
    expect(agenda.executar).toHaveBeenCalledTimes(1);
  });

  it("resposta cortada ainda gerando: o done completed tardio não arma e o áudio tardio não toca", async () => {
    const agenda = agendaFalsa();
    abrirPonte(agenda);
    await abrirSessao();
    chamarTool("preparar_agendamento", "call-p", { tipo: "consulta-inicial", hora: "14:00" });
    const codigo = /prep-\d+/.exec(await outputDe("call-p"))?.[0];

    const antes = escritas();
    audioDoModelo("resp-leitura", "item-l", 50);
    await vi.waitFor(() => expect(escritas() - antes).toBeGreaterThanOrEqual(2));
    pessoaComecaAFalar();
    const depoisDoCorte = escritas();
    audioDoModelo("resp-leitura", "item-l", 50); // chegou depois do corte
    transcricaoDaResposta("resp-leitura", TRANSCRICAO_PADRAO);
    fakes.ultimoWs!.emit(
      "message",
      JSON.stringify({
        type: "response.done",
        response: { id: "resp-leitura", status: "completed", output: [{ type: "message" }], metadata: marcaDaUltimaLeitura() },
      }),
    );
    await new Promise((r) => setTimeout(r, 150));
    expect(escritas()).toBeLessThanOrEqual(depoisDoCorte + 1);

    falaDoCliente();
    chamarTool("confirmar_agendamento", "call-q", { id: codigo });
    expect(await outputDe("call-q")).toMatch(/nada foi marcado/i);
    expect(agenda.executar).not.toHaveBeenCalled();
  });

  it("fora da agenda: depois da fala por cima o agente volta a responder normalmente", async () => {
    abrirPonte();
    await abrirSessao();
    const antes = escritas();
    audioDoModelo("resp-a", "item-a", 100);
    await vi.waitFor(() => expect(escritas() - antes).toBeGreaterThanOrEqual(2));
    pessoaComecaAFalar();
    await new Promise((r) => setTimeout(r, 60));
    falaDoCliente();

    const base = escritas();
    audioDoModelo("resp-a", "item-a", 40); // resto da resposta cortada: descartado
    fakes.ultimoWs!.emit("message", JSON.stringify({ type: "response.created", response: { id: "resp-b" } }));
    audioDoModelo("resp-b", "item-b", 10);
    await vi.waitFor(() => expect(escritas() - base).toBeGreaterThanOrEqual(10));
    await new Promise((r) => setTimeout(r, 150));
    expect(escritas() - base).toBeLessThanOrEqual(11);
    // Nenhum truncate novo: a resposta nova tocou inteira.
    expect(truncates()).toHaveLength(1);
  });
});

/**
 * (o) O QUE A AUDITORIA DA FALA POR CIMA PEDIU.
 *
 * 1. a trava confere o CONTEÚDO lido (dia e hora na transcrição da resposta
 *    marcada), e o pedido de leitura vai com `tool_choice: "none"` e
 *    instruções próprias;
 * 2. teto de releituras por preparo — passou dele, o preparo é descartado e o
 *    agente diz que a equipe confirma;
 * 3. toda fala por cima corta a resposta em andamento, mesmo sem áudio na
 *    fila — e a trava armada continua valendo depois da fala da pessoa;
 * 4. a releitura pendente só some quando a resposta marcada é criada;
 * 5. despedida cancelada ou interrompida não desliga a ligação.
 *
 * SABOTAGEM:
 * - armar só pela marca, sem conferir a transcrição, derruba "só pergunta";
 * - tirar o teto derruba "teto de releituras";
 * - voltar a marcar como interrompida só com a fila cheia derruba "fala antes
 *   do áudio" e "sem ids";
 * - limpar `releituraPendente` ao ENVIAR o pedido derruba "resposta ativa";
 * - aceitar `encerrar_chamada` de resposta cancelada ou interrompida derruba
 *   "despedida cortada".
 */
describe("(o) auditoria da fala por cima", () => {
  type Enviado = {
    type: string;
    event_id?: string;
    response?: { metadata?: Record<string, string>; tool_choice?: string; instructions?: string };
  };
  const todos = () => fakes.ultimoWs!.send.mock.calls.map((c) => JSON.parse(c[0] as string) as Enviado);
  const creates = () => todos().filter((e) => e.type === "response.create");
  const marcados = () => creates().filter((e) => e.response?.metadata);
  const pessoaComecaAFalar = () =>
    fakes.ultimoWs!.emit("message", JSON.stringify({ type: "input_audio_buffer.speech_started", item_id: "item-u" }));

  async function preparado() {
    const agenda = agendaFalsa();
    abrirPonte(agenda);
    await abrirSessao();
    chamarTool("preparar_agendamento", "call-p", { tipo: "consulta-inicial", hora: "14:00" });
    const codigo = /prep-\d+/.exec(await outputDe("call-p"))?.[0];
    return { agenda, codigo };
  }

  it("1. o pedido de leitura vai com tool_choice none e instruções com o resumo", async () => {
    await preparado();
    const pedido = marcados().at(-1)!;
    expect(pedido.response!.tool_choice).toBe("none");
    expect(pedido.response!.instructions).toContain("Você é a Ana.");
    expect(pedido.response!.instructions).toContain("Consulta inicial, segunda-feira, 10 de novembro, às 14 horas.");
  });

  it("1. leitura marcada que só pergunta \"posso confirmar?\" não arma, e o bridge pede a releitura na hora", async () => {
    const { agenda, codigo } = await preparado();
    const antes = marcados().length;
    respostaDoModelo({ transcricao: "Posso confirmar?" });
    expect(marcados().length).toBe(antes + 1);

    falaDoCliente(); // "sim"
    chamarTool("confirmar_agendamento", "call-q", { id: codigo });
    expect(await outputDe("call-q")).toMatch(/nada foi marcado/i);
    expect(agenda.executar).not.toHaveBeenCalled();

    leituraDoResumo();
    falaDoCliente();
    chamarTool("confirmar_agendamento", "call-r", { id: codigo });
    await outputDe("call-r");
    expect(agenda.executar).toHaveBeenCalledTimes(1);
  });

  it("1. leitura sem transcrição não arma", async () => {
    const { agenda, codigo } = await preparado();
    respostaDoModelo({ transcricao: null });
    falaDoCliente();
    chamarTool("confirmar_agendamento", "call-q", { id: codigo });
    expect(await outputDe("call-q")).toMatch(/nada foi marcado/i);
    expect(agenda.executar).not.toHaveBeenCalled();
  });

  it("2. teto de releituras: na quarta leitura falha o preparo é descartado e a equipe confirma", async () => {
    const { agenda, codigo } = await preparado();
    expect(marcados()).toHaveLength(1);
    for (let i = 0; i < 3; i++) respostaDoModelo({ transcricao: "Posso confirmar?" });
    expect(marcados()).toHaveLength(4); // a leitura e as três releituras

    respostaDoModelo({ transcricao: "Posso confirmar?" });
    expect(marcados()).toHaveLength(4);
    const desistencia = creates().at(-1)!;
    expect(desistencia.response?.metadata).toBeUndefined();
    expect(desistencia.response?.tool_choice).toBe("none");
    expect(desistencia.response?.instructions).toMatch(/equipe/i);

    falaDoCliente();
    chamarTool("confirmar_agendamento", "call-q", { id: codigo });
    expect(await outputDe("call-q")).toMatch(/não tenho nada preparado/i);
    expect(agenda.executar).not.toHaveBeenCalled();

    // Um preparo novo começa do zero.
    chamarTool("preparar_agendamento", "call-p2", { tipo: "consulta-inicial", hora: "14:00" });
    const novo = /prep-\d+/.exec(await outputDe("call-p2"))?.[0];
    leituraDoResumo();
    falaDoCliente();
    chamarTool("confirmar_agendamento", "call-r", { id: novo });
    await outputDe("call-r");
    expect(agenda.executar).toHaveBeenCalledTimes(1);
  });

  it("2. teto também pela recusa do confirmar: depois de três releituras, descarta sem gravar", async () => {
    const { agenda, codigo } = await preparado();
    for (let i = 0; i < 3; i++) {
      chamarTool("confirmar_agendamento", `call-c${i}`, { id: codigo });
      expect(await outputDe(`call-c${i}`)).toMatch(/nada foi marcado/i);
    }
    chamarTool("confirmar_agendamento", "call-c3", { id: codigo });
    expect(await outputDe("call-c3")).toMatch(/equipe/i);
    expect(creates().at(-1)!.response?.metadata).toBeUndefined();

    leituraDoResumo();
    falaDoCliente();
    chamarTool("confirmar_agendamento", "call-c4", { id: codigo });
    expect(await outputDe("call-c4")).toMatch(/não tenho nada preparado/i);
    expect(agenda.executar).not.toHaveBeenCalled();
  });

  it("3. fala que começa antes de chegar o áudio da leitura corta a leitura", async () => {
    const { agenda, codigo } = await preparado();
    respostaDoModelo({ antesDoDone: pessoaComecaAFalar });
    falaDoCliente(); // "pode" — dita por cima
    chamarTool("confirmar_agendamento", "call-q", { id: codigo });
    expect(await outputDe("call-q")).toMatch(/nada foi marcado/i);
    expect(agenda.executar).not.toHaveBeenCalled();
  });

  it("3. fala por cima de áudio sem ids e sem response.created: a leitura conta como cortada", async () => {
    const { agenda, codigo } = await preparado();
    respostaDoModelo({
      semCreated: true,
      antesDoDone: () => {
        fakes.ultimoWs!.emit(
          "message",
          JSON.stringify({ type: "response.output_audio.delta", delta: Buffer.alloc(50 * 160, 0xff).toString("base64") }),
        );
        pessoaComecaAFalar();
      },
    });
    await new Promise((r) => setTimeout(r, 60));
    falaDoCliente();
    chamarTool("confirmar_agendamento", "call-q", { id: codigo });
    expect(await outputDe("call-q")).toMatch(/nada foi marcado/i);
    expect(agenda.executar).not.toHaveBeenCalled();
  });

  it("3. trava armada, depois a pessoa fala (speech_started + committed): confirma", async () => {
    const { agenda, codigo } = await preparado();
    leituraDoResumo();
    pessoaComecaAFalar();
    falaDoCliente();
    chamarTool("confirmar_agendamento", "call-q", { id: codigo });
    await outputDe("call-q");
    expect(agenda.executar).toHaveBeenCalledTimes(1);
  });

  it("4. pedido de releitura recusado por resposta ativa volta a ficar pendente", async () => {
    await preparado();
    respostaDoModelo({ status: "cancelled" }); // leitura cortada
    respostaDoModelo({ semMarca: true }); // a resposta à interrupção
    expect(marcados()).toHaveLength(2);
    // Antes de a resposta marcada ser criada, outro fim de resposta não pede em dobro.
    respostaDoModelo({ semMarca: true });
    expect(marcados()).toHaveLength(2);

    fakes.ultimoWs!.emit(
      "message",
      JSON.stringify({
        type: "error",
        error: {
          type: "invalid_request_error",
          code: "conversation_already_has_active_response",
          message: "Conversation already has an active response",
          event_id: marcados().at(-1)!.event_id,
        },
      }),
    );
    respostaDoModelo({ semMarca: true });
    expect(marcados()).toHaveLength(3);
  });

  it("5. despedida cancelada não desliga a ligação", async () => {
    const encerrou = vi.fn();
    abrirPonte(undefined, encerrou);
    await abrirSessao();
    fakes.ultimoWs!.emit("message", JSON.stringify({ type: "response.created", response: { id: "resp-tchau" } }));
    fakes.ultimoWs!.emit(
      "message",
      JSON.stringify({
        type: "response.done",
        response: { id: "resp-tchau", status: "cancelled", output: [{ type: "function_call", name: "encerrar_chamada" }] },
      }),
    );
    await new Promise((r) => setTimeout(r, 100));
    expect(encerrou).not.toHaveBeenCalled();
  });

  it("5. despedida interrompida pela fala não desliga — nem pela function, nem pela narração", async () => {
    const encerrou = vi.fn();
    abrirPonte(undefined, encerrou);
    await abrirSessao();
    fakes.ultimoWs!.emit("message", JSON.stringify({ type: "response.created", response: { id: "resp-tchau" } }));
    pessoaComecaAFalar();
    fakes.ultimoWs!.emit(
      "message",
      JSON.stringify({
        type: "response.output_audio_transcript.done",
        response_id: "resp-tchau",
        item_id: "item-tchau",
        transcript: "Até mais! (functions.encerrar_chamada)",
      }),
    );
    fakes.ultimoWs!.emit(
      "message",
      JSON.stringify({
        type: "response.done",
        response: { id: "resp-tchau", status: "completed", output: [{ type: "function_call", name: "encerrar_chamada" }] },
      }),
    );
    await new Promise((r) => setTimeout(r, 100));
    expect(encerrou).not.toHaveBeenCalled();
  });

  it("5. despedida normal segue desligando", async () => {
    const encerrou = vi.fn();
    abrirPonte(undefined, encerrou);
    await abrirSessao();
    fakes.ultimoWs!.emit("message", JSON.stringify({ type: "response.created", response: { id: "resp-tchau" } }));
    fakes.ultimoWs!.emit(
      "message",
      JSON.stringify({
        type: "response.done",
        response: { id: "resp-tchau", status: "completed", output: [{ type: "function_call", name: "encerrar_chamada" }] },
      }),
    );
    await vi.waitFor(() => expect(encerrou).toHaveBeenCalledWith("ia encerrou a chamada"));
  });
});
