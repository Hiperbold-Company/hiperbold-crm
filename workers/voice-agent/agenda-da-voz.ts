/**
 * workers/voice-agent/agenda-da-voz.ts
 *
 * A AGENDA DENTRO DA LIGAÇÃO — o que o agente de voz pode fazer com ela.
 *
 * O agente de TEXTO já marca consulta pelo MCP (`lib/mcp/tools/agendamento.ts`),
 * mas a voz não tinha nenhuma dessas ferramentas: quem ligava ouvia "vou
 * verificar" e o horário não era marcado. Este arquivo é a PONTE, e ele não
 * reimplementa nada: cada operação chama o `handler` de verdade da tool de
 * texto, com o `McpContext` montado a partir da LIGAÇÃO.
 *
 * Por que aqui (worker) e não no bridge:
 * - o bridge (`audioSocketBridge.ts`) fala com a OpenAI e não conhece banco —
 *   ele só declara as tools, guarda o preparo pendente da ligação e devolve
 *   TEXTO curto para o modelo falar;
 * - `supabase`, `organizationId` e `contactId` vêm da linha de `voice_calls`
 *   (workers/voice-agent/index.ts), nunca dos argumentos da tool.
 *
 * ⚠️ AUTORIZAÇÃO: os handlers são chamados DIRETO, sem passar pelo
 * `requiresRole`/`requiresScope` do MCP (`lib/mcp/types.ts`). Isso é de
 * propósito e é o desenho: numa ligação não existe token de API nem papel de
 * usuário — a autorização é ter entrado na fila do SIP, o agente estar
 * configurado para aquela organização e quem administra ter ligado
 * `config.agenda_na_ligacao` (desligada de fábrica; tudo checado em
 * `handleAudioSocketConnection` antes de abrir a sessão paga). O caminho de TEXTO continua com a régua dele,
 * intacta: nada aqui afrouxa o `guard` do MCP.
 *
 * O que a pessoa fala ao telefone (e o que o modelo escreve) é entrada NÃO
 * confiável: toda consulta passa pelo `inputSchema` da própria tool de texto
 * antes do handler, e o `tipo` só é aceito se for um slug que a própria
 * organização devolveu em `crm_list_event_types`. O contato é o da linha de
 * `voice_calls` (resolvido pelo número em `lib/voip/resolve-caller.ts`), nunca
 * um nome dito na ligação.
 *
 * Ferramenta desligada em IA › Ações (`lib/ai/ferramentas/desligadas.ts`):
 * `ferramentasDesligadas` recebe o conjunto que o worker leu, e uma tool `crm_*`
 * que esteja nele não roda pela voz, como não roda pelo texto. Hoje a agenda
 * fica FORA da lista que pode ser desligada (e da confirmação humana — ver
 * `lib/ai/confirmacao/ferramentas.ts`), então a guarda é inerte; ela existe
 * para a voz acompanhar o texto no dia em que isso mudar. A confirmação da
 * voz é a FALADA: nada é gravado sem a pessoa ouvir dia e hora e responder.
 */

import { z } from "zod";
import type { SupabaseClient } from "@supabase/supabase-js";

import { publicarAvisoDeRemarcacaoPorVoz } from "@/lib/agenda/aviso-de-remarcacao-por-voz";
import { auditMcpToolCall } from "@/lib/mcp/audit";
import type { McpContext } from "@/lib/mcp/types";
import {
  crmBookAppointment,
  crmFindFreeSlots,
  crmListAppointments,
  crmListEventTypes,
  crmRescheduleAppointment,
} from "@/lib/mcp/tools/agendamento";

import { horarioDoQuando, type HorarioDoResumo } from "./resumo-foi-lido";

/** Dias que a voz olha para a frente quando a pessoa não diz o dia. */
const DIAS_A_FRENTE_PADRAO = 7;
/**
 * Janela dos compromissos FUTUROS que a voz olha, a partir de agora. A tool
 * lista do mais antigo para o mais novo e corta em `limite`: sem a janela, um
 * cliente com 20 consultas passadas não ouviria a próxima. Abaixo do teto de
 * `MAXIMO_DE_DIAS` (62) da consulta.
 */
const DIAS_DE_FUTUROS = 60;
/** Teto de opções FALADAS por resposta — mais que isso vira lista de telefone. */
const OPCOES_FALADAS = 3;
/**
 * Teto de marcações e remarcações GRAVADAS por ligação. A identidade na voz é
 * só o número de quem liga; uma ligação não pode virar fábrica de horários
 * presos na agenda. Passou disso, a equipe continua pelo atendimento.
 */
export const MAX_ESCRITAS_POR_LIGACAO = 2;

const MESES = [
  "janeiro",
  "fevereiro",
  "março",
  "abril",
  "maio",
  "junho",
  "julho",
  "agosto",
  "setembro",
  "outubro",
  "novembro",
  "dezembro",
] as const;

/**
 * O contrato que o bridge consome. Tudo devolve TEXTO pronto para o modelo
 * falar: nada de JSON, nada de UUID (`compromisso.id` morre aqui dentro).
 */
export interface ArgsDeHorarios {
  tipo: string;
  dia?: string;
  dias_a_frente?: number;
}

export interface ArgsDeCompromissos {
  dia?: string;
}

export interface ArgsDePreparo {
  tipo: string;
  hora: string;
  dia?: string;
  dias_a_frente?: number;
  remarcar?: boolean;
}

export interface PreparoDaVoz {
  operacao: "marcar" | "remarcar";
  /** Argumentos do handler, SEM organização e SEM contato — os dois vêm da ligação. */
  args: Record<string, unknown>;
  /** Frase pronta para ser LIDA EM VOZ ALTA: tipo, dia e hora. */
  resumo: string;
  /**
   * Dia, mês, hora e minuto do horário NOVO, no fuso da organização (os do
   * rótulo `quando`). A ponte confere que a leitura os disse
   * (`resumo-foi-lido.ts`) antes de armar a trava do "sim".
   */
  horario: HorarioDoResumo;
}

export interface RecusaDaVoz {
  recusa: string;
}

export interface AgendaDaVoz {
  listarTipos(): Promise<string>;
  horariosLivres(args: ArgsDeHorarios): Promise<string>;
  listarCompromissos(args: ArgsDeCompromissos): Promise<string>;
  preparar(args: ArgsDePreparo): Promise<PreparoDaVoz | RecusaDaVoz>;
  executar(operacao: PreparoDaVoz["operacao"], args: Record<string, unknown>): Promise<string>;
}

export interface ContextoDaAgendaNaVoz {
  supabase: SupabaseClient;
  /** Da linha de `voice_calls` — a ÚNICA organização que esta ligação alcança. */
  organizationId: string;
  callId: string;
  /** A linha de `ai_agents` do agente de voz — o ATOR da escrita (timeline e auditoria). */
  agentId: string;
  /**
   * Quem está sendo atendido — o contato da linha de `voice_calls`. Obrigatório:
   * sem ele `crm_list_appointments` não teria a quem se restringir, e o worker
   * nem monta a agenda.
   */
  contactId: string;
  /** Ferramentas desligadas pela organização (IA › Ações), lidas pelo worker. */
  ferramentasDesligadas?: ReadonlySet<string>;
}

/** Fala quando a ferramenta está desligada nesta organização. */
const FALA_DESLIGADA =
  "Por esta ligação eu não consigo mexer na agenda. Alguém da equipe confirma com você.";
/** Fala quando a ligação já marcou/remarcou o que podia (`MAX_ESCRITAS_POR_LIGACAO`). */
const FALA_TETO =
  "Por esta ligação eu já fiz o que podia na agenda. Para outro horário, alguém da equipe confirma com você.";
/**
 * Fala quando o rótulo do horário não veio no formato esperado: sem dia e hora
 * estruturados a leitura não tem como ser conferida, e nada se prepara.
 */
const FALA_HORARIO_ILEGIVEL = "Não consegui confirmar esse horário por aqui. Alguém da equipe confirma com você.";
/** Fala quando não há compromisso FUTURO — a lista do handler pode ter passados. */
const FALA_SEM_FUTUROS = "Não encontrei nenhum compromisso futuro marcado no seu nome.";
/** Fala quando o tipo pedido não é um dos atendimentos cadastrados. */
const FALA_TIPO_DESCONHECIDO =
  "Não encontrei esse atendimento. Posso dizer quais atendimentos a empresa agenda.";

// ─── fala ────────────────────────────────────────────────────────────────────

/** "segunda-feira 10/11 às 14:00" → "segunda-feira, 10 de novembro, às 14 horas". */
export function falarQuando(quando: string): string {
  const m = /^(\S+) (\d{2})\/(\d{2}) às (\d{2}):(\d{2})$/.exec(quando.trim());
  if (!m) return quando.trim();
  const [, diaDaSemana, dia, mes, hora, minuto] = m;
  const horaFalada = minuto === "00" ? `${Number(hora)} horas` : `${Number(hora)} e ${Number(minuto)}`;
  return `${diaDaSemana}, ${Number(dia)} de ${MESES[Number(mes) - 1] ?? ""}, às ${horaFalada}`.replace(
    "de ,",
    "de",
  );
}

/** A hora de um `quando` — "14:00". Vazia quando o rótulo não é o esperado. */
function horaDoQuando(quando: string): string {
  const marca = quando.lastIndexOf(" às ");
  return marca === -1 ? "" : quando.slice(marca + 4).trim();
}

/** Aceita "14:00", "14h", "14h30", "9" — a fala vira esses formatos todos. */
export function normalizarHora(texto: string): string | null {
  const cru = texto.trim().toLowerCase().replace(/h/g, ":").replace(/:$/, "");
  const m = /^(\d{1,2})(?::(\d{2}))?$/.exec(cru);
  if (!m) return null;
  const hora = Number(m[1]);
  const minuto = Number(m[2] ?? "00");
  if (hora > 23 || minuto > 59) return null;
  return `${String(hora).padStart(2, "0")}:${String(minuto).padStart(2, "0")}`;
}

/** No máximo DUAS frases — o que sai daqui é falado, não lido na tela. */
function duasFrases(texto: string): string {
  const frases = texto
    .trim()
    .split(/(?<=[.!?])\s+/)
    .filter((f) => f.length > 0);
  return frases.slice(0, 2).join(" ");
}

/** Lista falada: "a, b e c". */
function juntarFalado(itens: string[]): string {
  if (itens.length === 0) return "";
  if (itens.length === 1) return itens[0]!;
  return `${itens.slice(0, -1).join(", ")} e ${itens.at(-1)!}`;
}

function textoDe(valor: unknown): string {
  return typeof valor === "string" ? valor.trim() : "";
}

function listaDe<T>(valor: unknown): T[] {
  return Array.isArray(valor) ? (valor as T[]) : [];
}

// ─── tipos que as tools publicam ─────────────────────────────────────────────

interface TipoFalado {
  slug: string;
  nome: string;
  duracao_minutos?: number;
}

interface HorarioFalado {
  inicio: string;
  quando: string;
}

/**
 * O que a voz usa de um compromisso. O `titulo` que a tool devolve NÃO entra:
 * é texto livre (pode ser dado de saúde) e a identidade na voz é só o número
 * de quem liga. Fala-se o TIPO e a data/hora, e só dos futuros.
 */
interface CompromissoFalado {
  id: string;
  inicio: string;
  quando: string;
  situacao?: string;
  tipo?: { slug: string; nome: string } | null;
}

interface PayloadDeHorarios {
  horarios?: HorarioFalado[];
  motivo?: string;
  mensagem?: string;
  publicou_horarios?: boolean;
}

// ─── a ponte ─────────────────────────────────────────────────────────────────

export function montarAgendaDaVoz(entrada: ContextoDaAgendaNaVoz): AgendaDaVoz {
  /**
   * O contexto de TODA chamada de tool nasce daqui, e só daqui.
   *
   * `organizationId` e `contatoDoTurno` são da LIGAÇÃO; `supabase` é o admin
   * client do worker. Nenhum argumento vindo do modelo alcança estes campos —
   * é o que impede uma ligação de uma organização ler ou escrever na agenda de
   * outra. (`contatoDoTurno` faz `crm_list_appointments` recusar consulta de
   * outro contato sem que este arquivo repita a régua.)
   */
  function contextoDaTool(): McpContext {
    return {
      organizationId: entrada.organizationId,
      role: "ai_operator",
      // Mesma forma do turno de texto (`lib/agent-engine/edge/crm/mcp-tools.ts`):
      // o ator é o AGENTE, e `agent_id` é o que vai para a timeline com FK.
      actor: {
        type: "ai_agent",
        id: entrada.agentId,
        agent_id: entrada.agentId,
        role: "ai_operator",
      },
      // Ligação não tem token de API: vazio de propósito, e `auditMcpToolCall`
      // grava ausente (a coluna é uuid).
      apiTokenId: "",
      // A CHAMADA DE ORIGEM: vai como `request_id` na auditoria que o próprio
      // handler grava (`agenda.appointment_created` / `_rescheduled`).
      requestId: entrada.callId,
      supabase: entrada.supabase,
      contatoDoTurno: entrada.contactId,
      ...(entrada.ferramentasDesligadas ? { ferramentasDesligadas: entrada.ferramentasDesligadas } : {}),
    };
  }

  function desligada(nome: string): boolean {
    return entrada.ferramentasDesligadas?.has(nome) ?? false;
  }

  /** O `tipo` só vale se for um slug que esta organização devolveu. */
  async function tipoConhecido(slug: string): Promise<boolean> {
    if (slug === "") return false;
    return (await tipos()).some((t) => t.slug === slug);
  }

  /** Cache por LIGAÇÃO: o nome do tipo não muda no meio da conversa. */
  let tiposDaOrg: TipoFalado[] | null = null;

  async function tipos(): Promise<TipoFalado[]> {
    if (tiposDaOrg !== null) return tiposDaOrg;
    const r = (await crmListEventTypes.handler({}, contextoDaTool())) as {
      tipos?: TipoFalado[];
    };
    tiposDaOrg = listaDe<TipoFalado>(r.tipos);
    return tiposDaOrg;
  }

  async function nomeDoTipo(slug: string): Promise<string> {
    const achado = (await tipos()).find((t) => t.slug === slug);
    return achado?.nome ?? "";
  }

  async function horariosLivresDoPeriodo(
    tipo: string,
    args: { dia?: string; dias_a_frente?: number },
  ): Promise<PayloadDeHorarios> {
    // Entrada do modelo: passa pelo schema da PRÓPRIA tool antes do handler.
    const lido = z.object(crmFindFreeSlots.inputSchema).safeParse({
      event_type_slug: tipo,
      // `dia` sozinho recorta naquele dia civil; sem ele, a janela é relativa
      // (o modelo da voz NÃO sabe que dia é hoje — ver INSTRUCAO_AGENDA).
      ...(args.dia ? { dia: args.dia } : { dias_a_frente: args.dias_a_frente ?? DIAS_A_FRENTE_PADRAO }),
    });
    if (!lido.success) {
      return { horarios: [], mensagem: "Não entendi o dia. Pode dizer de novo qual dia você prefere?" };
    }
    return (await crmFindFreeSlots.handler(lido.data, contextoDaTool())) as PayloadDeHorarios;
  }

  /** Até 2 alternativas para oferecer quando o horário pedido não serve. */
  function alternativasFaladas(payload: PayloadDeHorarios, horaPedida?: string): string {
    const opcoes = listaDe<HorarioFalado>(payload.horarios)
      .filter((h) => horaPedida === undefined || horaDoQuando(h.quando) !== horaPedida)
      .slice(0, 2)
      .map((h) => falarQuando(h.quando));
    if (opcoes.length === 0) return "";
    return ` Tenho ${juntarFalado(opcoes)}.`;
  }

  /** Escritas que a ligação já GRAVOU — contra `MAX_ESCRITAS_POR_LIGACAO`. */
  let escritasFeitas = 0;

  function noTeto(): boolean {
    return escritasFeitas >= MAX_ESCRITAS_POR_LIGACAO;
  }

  /**
   * A LEITURA da agenda do contato, auditada: toda chamada a
   * `crm_list_appointments` feita pela voz passa por aqui (a consulta falada e
   * as internas do remarcar), e deixa `mcp.tool_called` com o agente e a
   * ligação (`voice_call_id`). Sem conteúdo: nem resumo do resultado, nem
   * título — só a tool, o dia pedido e se deu certo.
   */
  async function lerCompromissos(
    input: z.infer<z.ZodObject<typeof crmListAppointments.inputSchema>>,
  ): Promise<{ compromissos?: CompromissoFalado[]; mensagem?: string }> {
    const ctx = contextoDaTool();
    const inicio = Date.now();
    const rastro = {
      ctx,
      toolName: crmListAppointments.name,
      args: (input.dia ? { dia: input.dia } : {}) as Record<string, unknown>,
      chamadaDeVoz: entrada.callId,
    };
    try {
      const r = (await crmListAppointments.handler(input, ctx)) as {
        compromissos?: CompromissoFalado[];
        mensagem?: string;
      };
      void auditMcpToolCall({ ...rastro, durationMs: Date.now() - inicio, success: true });
      return r;
    } catch (err) {
      void auditMcpToolCall({
        ...rastro,
        durationMs: Date.now() - inicio,
        success: false,
        errorMessage: err instanceof Error ? err.message : "unknown_error",
      });
      throw err;
    }
  }

  /** Só os que ainda vão acontecer e não foram cancelados, do mais próximo ao mais longe. */
  function soFuturos(lista: CompromissoFalado[]): CompromissoFalado[] {
    const agora = Date.now();
    return lista
      .filter((c) => {
        if (c.situacao !== "confirmed" && c.situacao !== "pending") return false;
        const inicio = new Date(c.inicio).getTime();
        return Number.isFinite(inicio) && inicio > agora;
      })
      .sort((a, b) => new Date(a.inicio).getTime() - new Date(b.inicio).getTime());
  }

  /** `de`/`ate` de agora até `DIAS_DE_FUTUROS` dias — o par que a tool aceita. */
  function janelaDeFuturos(): { de: string; ate: string } {
    const agora = Date.now();
    return {
      de: new Date(agora).toISOString(),
      ate: new Date(agora + DIAS_DE_FUTUROS * 24 * 60 * 60 * 1000).toISOString(),
    };
  }

  async function compromissosFuturos(): Promise<CompromissoFalado[]> {
    const r = await lerCompromissos({ limite: 20, contact_id: entrada.contactId, ...janelaDeFuturos() });
    return soFuturos(listaDe<CompromissoFalado>(r.compromissos));
  }

  return {
    async listarTipos() {
      if (desligada(crmListEventTypes.name)) return FALA_DESLIGADA;
      const r = (await crmListEventTypes.handler({}, contextoDaTool())) as {
        tipos?: TipoFalado[];
        mensagem?: string;
      };
      const lista = listaDe<TipoFalado>(r.tipos);
      if (lista.length === 0) {
        return duasFrases(
          textoDe(r.mensagem) ||
            "Não encontrei os atendimentos cadastrados nesta empresa. Alguém da equipe confirma.",
        );
      }
      const falados = lista
        .slice(0, OPCOES_FALADAS)
        .map((t) =>
          t.duracao_minutos
            ? `${t.nome}, ${t.duracao_minutos} minutos`
            : t.nome,
        );
      return duasFrases(`Os atendimentos são: ${juntarFalado(falados)}. Qual deles você quer?`);
    },

    async horariosLivres(args) {
      const tipo = textoDe(args.tipo);
      if (tipo === "") return "Preciso saber qual atendimento você quer antes de olhar a agenda.";
      if (desligada(crmFindFreeSlots.name)) return FALA_DESLIGADA;
      if (!(await tipoConhecido(tipo))) return FALA_TIPO_DESCONHECIDO;
      const payload = await horariosLivresDoPeriodo(tipo, args);
      const horarios = listaDe<HorarioFalado>(payload.horarios);
      if (horarios.length === 0) {
        if (payload.publicou_horarios === false) {
          return "O atendente ainda não publicou os horários dele. Alguém da equipe confirma.";
        }
        return duasFrases(
          textoDe(payload.mensagem) ||
            "Não achei horário livre nesse período. Quer que eu olhe outro dia?",
        );
      }
      const falados = horarios.slice(0, OPCOES_FALADAS).map((h) => falarQuando(h.quando));
      return duasFrases(`Tenho ${juntarFalado(falados)}. Qual serve para você?`);
    },

    async listarCompromissos(args) {
      if (desligada(crmListAppointments.name)) return FALA_DESLIGADA;
      const lido = z.object(crmListAppointments.inputSchema).safeParse({
        limite: 20,
        contact_id: entrada.contactId,
        ...(args.dia ? { dia: args.dia } : janelaDeFuturos()),
      });
      if (!lido.success) return "Não entendi o dia. Pode dizer de novo qual dia você quer olhar?";
      const r = await lerCompromissos(lido.data);
      const todos = listaDe<CompromissoFalado>(r.compromissos);
      if (todos.length === 0) {
        return duasFrases(textoDe(r.mensagem) || FALA_SEM_FUTUROS);
      }
      // Passados e cancelados não são falados; o título nunca é (ver CompromissoFalado).
      const lista = soFuturos(todos);
      if (lista.length === 0) return FALA_SEM_FUTUROS;
      const primeiro = lista[0]!;
      const nome = primeiro.tipo?.nome || "um compromisso";
      if (lista.length === 1) {
        return duasFrases(`Você tem ${nome} em ${falarQuando(primeiro.quando)}.`);
      }
      return duasFrases(
        `Você tem ${nome} em ${falarQuando(primeiro.quando)}, e mais ${lista.length - 1}. ` +
          "Quer remarcar algum deles?",
      );
    },

    async preparar(args) {
      if (!entrada.contactId) {
        return {
          recusa:
            "Não consigo marcar por esta ligação porque não identifiquei seu cadastro. Alguém da equipe confirma com você.",
        };
      }
      if (desligada(args.remarcar === true ? crmRescheduleAppointment.name : crmBookAppointment.name)) {
        return { recusa: FALA_DESLIGADA };
      }
      if (noTeto()) return { recusa: FALA_TETO };
      const hora = normalizarHora(textoDe(args.hora));
      if (hora === null) {
        return { recusa: "Não entendi a hora — pode repetir que horas você prefere?" };
      }

      if (args.remarcar === true) {
        const futuros = await compromissosFuturos();
        const atual = futuros[0];
        if (!atual) {
          return { recusa: "Não encontrei compromisso marcado no seu nome. Quer marcar um novo?" };
        }
        // Com dois ou mais, "o mais próximo" pode não ser o que a pessoa quer
        // mover — e ela ouviria o resumo de outro. Por telefone, a equipe decide.
        if (futuros.length > 1) {
          return {
            recusa:
              "Você tem mais de um compromisso marcado, e por esta ligação eu só consigo remarcar quando há um. Alguém da equipe confirma com você qual mudar.",
          };
        }
        const tipoDoCompromisso = atual.tipo?.slug ?? "";
        if (tipoDoCompromisso === "") {
          return {
            recusa:
              "Não consegui identificar o tipo do seu compromisso para achar outro horário. Alguém da equipe confirma.",
          };
        }
        const payload = await horariosLivresDoPeriodo(tipoDoCompromisso, args);
        const horarios = listaDe<HorarioFalado>(payload.horarios);
        const escolhido = horarios.find((h) => horaDoQuando(h.quando) === hora);
        if (!escolhido) {
          const alternativas = alternativasFaladas(payload, hora);
          return {
            recusa: duasFrases(
              alternativas === ""
                ? "Não tem vaga nesse horário. Quer que eu olhe outro dia?"
                : `Não tem vaga nesse horário.${alternativas}`,
            ),
          };
        }
        const horarioNovo = horarioDoQuando(escolhido.quando);
        if (!horarioNovo) return { recusa: FALA_HORARIO_ILEGIVEL };
        const nome = atual.tipo?.nome || (await nomeDoTipo(tipoDoCompromisso)) || "seu compromisso";
        return {
          operacao: "remarcar",
          horario: horarioNovo,
          // Só o que o handler precisa: a organização e o contato vêm da ligação.
          args: { appointment_id: atual.id, new_starts_at: escolhido.inicio },
          resumo: duasFrases(
            `Remarcar ${nome}, de ${falarQuando(atual.quando)} para ${falarQuando(escolhido.quando)}.`,
          ),
        };
      }

      const tipo = textoDe(args.tipo);
      if (tipo === "") {
        return { recusa: "Preciso saber qual atendimento você quer marcar." };
      }
      if (!(await tipoConhecido(tipo))) return { recusa: FALA_TIPO_DESCONHECIDO };
      const payload = await horariosLivresDoPeriodo(tipo, args);
      const horarios = listaDe<HorarioFalado>(payload.horarios);
      const escolhido = horarios.find((h) => horaDoQuando(h.quando) === hora);
      if (!escolhido) {
        const alternativas = alternativasFaladas(payload, hora);
        return {
          recusa: duasFrases(
            alternativas === ""
              ? "Não tem vaga nesse horário. Quer que eu olhe outro dia?"
              : `Não tem vaga nesse horário.${alternativas}`,
          ),
        };
      }
      const horario = horarioDoQuando(escolhido.quando);
      if (!horario) return { recusa: FALA_HORARIO_ILEGIVEL };
      const nome = (await nomeDoTipo(tipo)) || tipo;
      return {
        operacao: "marcar",
        horario,
        args: { event_type_slug: tipo, starts_at: escolhido.inicio },
        resumo: duasFrases(`${nome}, ${falarQuando(escolhido.quando)}.`),
      };
    },

    async executar(operacao, args) {
      if (desligada(operacao === "marcar" ? crmBookAppointment.name : crmRescheduleAppointment.name)) {
        return FALA_DESLIGADA;
      }
      if (noTeto()) return FALA_TETO;
      if (operacao === "marcar") {
        if (!entrada.contactId) {
          return "Não consigo marcar por esta ligação. Alguém da equipe confirma com você.";
        }
        // A validação é o schema da PRÓPRIA tool de texto: se um dia o contrato
        // dela mudar, quem quebra aqui é este ponto, não a agenda.
        const lido = z.object(crmBookAppointment.inputSchema).safeParse({
          ...args,
          contact_id: entrada.contactId,
        });
        if (!lido.success) {
          return "Não consegui concluir o agendamento. Alguém da equipe confirma com você.";
        }
        const r = (await escritaAuditada(crmBookAppointment, lido.data, "marcado")) as {
          marcado?: boolean;
          compromisso?: { quando?: string; title?: string };
          aguarda_confirmacao?: boolean;
          mensagem?: string;
          motivo?: string;
        };
        const quando = textoDe(r.compromisso?.quando);
        if (r.marcado === false || quando === "") {
          return await recusaDeEscrita(r, args, operacao);
        }
        if (r.aguarda_confirmacao === true) {
          return duasFrases(
            `Separei ${falarQuando(quando)} para você. O horário ficou reservado e a equipe confirma.`,
          );
        }
        return duasFrases(`Pronto: marquei ${falarQuando(quando)}.`);
      }

      const lido = z.object(crmRescheduleAppointment.inputSchema).safeParse(args);
      if (!lido.success) {
        return "Não consegui concluir a remarcação. Alguém da equipe confirma com você.";
      }
      // O horário de ANTES, lido do banco (organização e contato da ligação),
      // para o aviso ao contato dizer "de … para …". Falha aqui não muda nada
      // na remarcação: o aviso sai só com o horário novo.
      const startsAtAntigo = await inicioAtualDoCompromisso(lido.data.appointment_id);
      const r = (await escritaAuditada(crmRescheduleAppointment, lido.data, "remarcado")) as {
        remarcado?: boolean;
        compromisso?: { quando?: string };
        mensagem?: string;
        motivo?: string;
      };
      const quando = textoDe(r.compromisso?.quando);
      if (r.remarcado === false || quando === "") {
        return await recusaDeEscrita(r, args, operacao);
      }
      // Decisão do dono do produto (02/12): toda remarcação feita PELA VOZ avisa
      // o contato no WhatsApp — o número de quem liga pode ser forjado. Nunca
      // lança e nunca muda a fala: a remarcação já está gravada.
      await publicarAvisoDeRemarcacaoPorVoz(entrada.supabase, {
        organizationId: entrada.organizationId,
        appointmentId: lido.data.appointment_id,
        contactId: entrada.contactId,
        callId: entrada.callId,
        startsAtAntigo,
        startsAtNovo: lido.data.new_starts_at,
      });
      return duasFrases(`Pronto: remarquei para ${falarQuando(quando)}.`);
    },
  };

  /** `starts_at` atual do compromisso, recortado à organização e ao contato da ligação. Nunca lança. */
  async function inicioAtualDoCompromisso(appointmentId: string): Promise<string | null> {
    try {
      const { data } = await entrada.supabase
        .from("calendar_appointments")
        .select("starts_at")
        .eq("organization_id", entrada.organizationId)
        .eq("contact_id", entrada.contactId)
        .eq("id", appointmentId)
        .maybeSingle();
      const inicio = (data as { starts_at?: unknown } | null)?.starts_at;
      return typeof inicio === "string" && inicio !== "" ? inicio : null;
    } catch {
      return null;
    }
  }

  /**
   * A escrita, com o MESMO rastro que o turno de texto deixa (`mcp.tool_called`
   * de `wrapMcpTool`), que esta ponte pula ao chamar o handler direto: ator = o
   * agente de voz, `voice_call_id` = a ligação de onde veio. Recusa do handler
   * (`{ marcado: false, motivo }`) entra como recusa, não como sucesso.
   */
  async function escritaAuditada<I>(
    def: { name: string; handler: (input: I, ctx: McpContext) => Promise<unknown> },
    input: I,
    chaveDoEfeito: "marcado" | "remarcado",
  ): Promise<unknown> {
    const ctx = contextoDaTool();
    const inicio = Date.now();
    const rastro = { ctx, toolName: def.name, args: input as Record<string, unknown>, chamadaDeVoz: entrada.callId };
    try {
      const r = (await def.handler(input, ctx)) as Record<string, unknown>;
      if (r[chaveDoEfeito] !== false) escritasFeitas += 1;
      const motivo = textoDe(r[chaveDoEfeito] === false ? r.motivo : undefined);
      void auditMcpToolCall({
        ...rastro,
        durationMs: Date.now() - inicio,
        success: r[chaveDoEfeito] !== false,
        ...(r[chaveDoEfeito] === false ? { desfecho: "recusa" as const, ...(motivo ? { motivo } : {}) } : {}),
      });
      return r;
    } catch (err) {
      void auditMcpToolCall({
        ...rastro,
        durationMs: Date.now() - inicio,
        success: false,
        errorMessage: err instanceof Error ? err.message : "unknown_error",
      });
      throw err;
    }
  }

  /**
   * Recusa de ESCRITA: a mensagem do handler já é a face do cliente, mas em voz
   * ela vem com instrução de modelo ("chame `crm_find_free_slots`"). Quando o
   * motivo é choque de horário, a fala certa é oferecer alternativas — nunca
   * repetir o horário que acabou de ser recusado.
   */
  async function recusaDeEscrita(
    r: { mensagem?: string; motivo?: string },
    args: Record<string, unknown>,
    operacao: PreparoDaVoz["operacao"],
  ): Promise<string> {
    const motivo = textoDe(r.motivo);
    const choqueDeHorario =
      motivo === "agenda_horario_indisponivel" || motivo === "agenda_fora_da_jornada";
    if (choqueDeHorario) {
      const tipo =
        operacao === "marcar"
          ? textoDe(args.event_type_slug)
          : (await compromissosFuturos())[0]?.tipo?.slug ?? "";
      if (tipo !== "") {
        const payload = await horariosLivresDoPeriodo(tipo, {});
        const alternativas = alternativasFaladas(payload);
        if (alternativas !== "") return duasFrases(`Não deu para confirmar esse horário.${alternativas}`);
      }
    }
    return duasFrases(
      textoDe(r.mensagem) || "Não consegui concluir o agendamento. Alguém da equipe confirma.",
    );
  }
}
