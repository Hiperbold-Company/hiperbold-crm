/**
 * As regras PURAS do assistente de "Nova campanha" (parte B): cinco passos sobre
 * o MESMO estado do formulário (`CamposDaCampanha`).
 *
 * Nada de regra nova aqui: cada passo reaproveita a função de grupo de
 * `camposDaCampanha.ts`, e o que este módulo acrescenta é só a DISTRIBUIÇÃO por
 * passo (a base legal mora no Público, não no Tipo) e o agendamento, que não
 * tinha regra porque a tela não oferecia agendar.
 *
 * Datas no fuso da ORGANIZAÇÃO, por `Intl` — sem biblioteca. "Hoje" é o dia no
 * relógio da empresa, não no do navegador nem em UTC: depois das 21h em Brasília
 * o UTC já é amanhã, e o `min` do campo de data diria que hoje já passou.
 */
import {
  problemasDaMensagem,
  problemasDoPublico,
  problemasDoRitmo,
  type CamposDaCampanha,
  type ContextoDaCampanha,
} from "./camposDaCampanha";

export type ContextoDoAssistente = ContextoDaCampanha & {
  /** Quantas pessoas o público alcança; `null` = ainda não contado (não bloqueia). */
  pessoas: number | null;
  agora: Date;
  /** Fuso IANA da organização. */
  fuso: string;
};

export type PassoDoAssistente = 1 | 2 | 3 | 4 | 5;

/** O campo da tela onde o erro aparece. */
export type CampoDoPasso =
  | "tipo"
  | "nome"
  | "canal"
  | "publico"
  | "lia"
  | "texto"
  | "modelo"
  | "intervalo"
  | "janela"
  | "quando_data"
  | "quando_hora";

/** O que falta (o código; a tela escolhe o texto). */
export type ProblemaDoPasso =
  | "tipo"
  | "nome"
  | "canal"
  | "criterio"
  | "publico_zero"
  | "lia"
  | "texto"
  | "modelo"
  | "intervalo"
  | "janela"
  | "quando_data"
  | "quando_hora";

export type ErrosDoPasso = Partial<Record<CampoDoPasso, ProblemaDoPasso>>;

/** Antecedência mínima de um agendamento para hoje. */
export const ANTECEDENCIA_MINIMA_MS = 15 * 60 * 1000;

/** Os erros do passo `n`, por campo. Objeto vazio = pode seguir. O passo 5 soma todos. */
export function validarPasso(n: PassoDoAssistente, c: CamposDaCampanha, ctx: ContextoDoAssistente): ErrosDoPasso {
  switch (n) {
    case 1:
      return errosDoTipo(c);
    case 2:
      return errosDoPublico(c, ctx);
    case 3:
      return errosDaMensagem(c, ctx);
    case 4:
      return errosDoQuando(c, ctx);
    case 5:
      return {
        ...errosDoTipo(c),
        ...errosDoPublico(c, ctx),
        ...errosDaMensagem(c, ctx),
        ...errosDoQuando(c, ctx),
      };
  }
}

function errosDoTipo(c: CamposDaCampanha): ErrosDoPasso {
  // A mesma régua de `problemasDePorOndeEnviar`, sem a base legal (que é do
  // passo do público: é a pergunta "com base em quê essas pessoas recebem?").
  const e: ErrosDoPasso = {};
  if (c.tipoEscolhido === null && c.canal === "") e.tipo = "tipo";
  if (c.nome.trim() === "") e.nome = "nome";
  if (c.canal === "") e.canal = "canal";
  return e;
}

function errosDoPublico(c: CamposDaCampanha, ctx: ContextoDoAssistente): ErrosDoPasso {
  const e: ErrosDoPasso = {};
  if (problemasDoPublico(c).includes("criterio")) e.publico = "criterio";
  else if (ctx.pessoas === 0) e.publico = "publico_zero";
  if (c.baseLegal === "legitimate_interest" && c.liaRef.trim() === "") e.lia = "lia";
  return e;
}

function errosDaMensagem(c: CamposDaCampanha, ctx: ContextoDoAssistente): ErrosDoPasso {
  const e: ErrosDoPasso = {};
  for (const p of problemasDaMensagem(c, ctx)) {
    if (p === "texto") e.texto = "texto";
    if (p === "modelo") e.modelo = "modelo";
  }
  return e;
}

function errosDoQuando(c: CamposDaCampanha, ctx: ContextoDoAssistente): ErrosDoPasso {
  const e: ErrosDoPasso = {};
  for (const p of problemasDoRitmo(c, ctx)) {
    if (p === "intervalo") e.intervalo = "intervalo";
    if (p === "janela") e.janela = "janela";
  }
  if (c.quando.modo !== "agendado") return e;
  return { ...e, ...errosDoAgendamento(c.quando.data, c.quando.hora, ctx.agora, ctx.fuso) };
}

/**
 * Data e hora de um agendamento: data antes de hoje (no fuso) → `quando_data`;
 * hoje a menos de 15 min de agora → `quando_hora`; vazios → os dois.
 * Exportada para o diálogo "Agendar" do detalhe usar a MESMA régua.
 */
export function errosDoAgendamento(
  data: string,
  hora: string,
  agora: Date,
  fuso: string,
): Pick<ErrosDoPasso, "quando_data" | "quando_hora"> {
  const e: Pick<ErrosDoPasso, "quando_data" | "quando_hora"> = {};
  const dataValida = partesDaData(data) !== null;
  if (!dataValida) e.quando_data = "quando_data";
  if (partesDaHora(hora) === null) e.quando_hora = "quando_hora";
  if (!dataValida) return e;

  const hoje = dataNoFuso(agora, fuso);
  if (hoje !== null && data < hoje) return { ...e, quando_data: "quando_data" };
  if (e.quando_hora) return e;

  const instante = instanteDoAgendamento(data, hora, fuso);
  if (instante === null || instante.getTime() < agora.getTime() + ANTECEDENCIA_MINIMA_MS) {
    e.quando_hora = "quando_hora";
  }
  return e;
}

// ═══ Datas no fuso, por Intl ═══

function partesDaData(data: string): { ano: number; mes: number; dia: number } | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(data);
  if (!m) return null;
  const ano = Number(m[1]);
  const mes = Number(m[2]);
  const dia = Number(m[3]);
  // Ida e volta: 2026-02-31 vira 03/03 no Date.UTC, e isso é data inválida.
  const d = new Date(Date.UTC(ano, mes - 1, dia));
  if (d.getUTCFullYear() !== ano || d.getUTCMonth() !== mes - 1 || d.getUTCDate() !== dia) return null;
  return { ano, mes, dia };
}

function partesDaHora(hora: string): { h: number; min: number } | null {
  const m = /^(\d{2}):(\d{2})$/.exec(hora);
  if (!m) return null;
  const h = Number(m[1]);
  const min = Number(m[2]);
  if (h > 23 || min > 59) return null;
  return { h, min };
}

const formatadores = new Map<string, Intl.DateTimeFormat>();

function formatador(fuso: string): Intl.DateTimeFormat {
  let f = formatadores.get(fuso);
  if (!f) {
    f = new Intl.DateTimeFormat("en-US", {
      timeZone: fuso,
      hourCycle: "h23",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    });
    formatadores.set(fuso, f);
  }
  return f;
}

interface Parede {
  ano: number;
  mes: number;
  dia: number;
  hora: number;
  minuto: number;
  segundo: number;
}

/** A hora de parede de um instante no fuso. Lança com fuso inválido. */
function paredeNoFuso(instante: Date, fuso: string): Parede {
  const p: Record<string, number> = {};
  for (const parte of formatador(fuso).formatToParts(instante)) {
    if (parte.type !== "literal") p[parte.type] = Number(parte.value);
  }
  return {
    ano: p.year!,
    mes: p.month!,
    dia: p.day!,
    hora: p.hour === 24 ? 0 : p.hour!,
    minuto: p.minute!,
    segundo: p.second!,
  };
}

/** O deslocamento do fuso (ms) naquele instante: parede − UTC. */
function deslocamento(ms: number, fuso: string): number {
  const w = paredeNoFuso(new Date(ms), fuso);
  const comoUtc = Date.UTC(w.ano, w.mes - 1, w.dia, w.hora, w.minuto, w.segundo);
  return comoUtc - Math.floor(ms / 1000) * 1000;
}

/** O instante UTC de uma hora de parede no fuso (com a correção de horário de verão). */
function instanteDaParede(ano: number, mes: number, dia: number, hora: number, minuto: number, fuso: string): Date {
  const palpite = Date.UTC(ano, mes - 1, dia, hora, minuto);
  const primeiro = palpite - deslocamento(palpite, fuso);
  const segundo = palpite - deslocamento(primeiro, fuso);
  return new Date(segundo);
}

/** `AAAA-MM-DD` do instante no fuso; `null` com fuso inválido. */
export function dataNoFuso(instante: Date, fuso: string): string | null {
  try {
    const w = paredeNoFuso(instante, fuso);
    return `${String(w.ano).padStart(4, "0")}-${dois(w.mes)}-${dois(w.dia)}`;
  } catch {
    return null;
  }
}

/** `HH:MM` do instante no fuso; `null` com fuso inválido. */
export function horaNoFuso(instante: Date, fuso: string): string | null {
  try {
    const w = paredeNoFuso(instante, fuso);
    return `${dois(w.hora)}:${dois(w.minuto)}`;
  } catch {
    return null;
  }
}

function dois(n: number): string {
  return String(n).padStart(2, "0");
}

/**
 * Data (`AAAA-MM-DD`) e hora (`HH:MM`) digitadas, no fuso da organização, como
 * o instante UTC que a ação `agendar` recebe. Entrada incompleta, inválida ou
 * fuso desconhecido: `null`.
 */
export function instanteDoAgendamento(data: string, hora: string, fuso: string): Date | null {
  const d = partesDaData(data);
  const h = partesDaHora(hora);
  if (!d || !h) return null;
  try {
    return instanteDaParede(d.ano, d.mes, d.dia, h.h, h.min, fuso);
  } catch {
    return null;
  }
}

// ═══ Previsão do envio ═══

export interface EntradaDaPrevisao {
  pessoas: number;
  /** Intervalo entre mensagens, em segundos (a média dos dois é o passo). */
  intervalo: { min: number; max: number };
  inicio: Date;
  /** Janela de envio em horas inteiras, `[inicio, fim)` no fuso. */
  janela: { inicio: number; fim: number };
  fuso: string;
}

/**
 * Quando a campanha começa e quando a última mensagem sai.
 *
 * Cada mensagem num instante, separadas pelo intervalo médio. A que cairia fora
 * de `[inicio, fim)` da janela espera a abertura seguinte; o início fora da
 * janela começa na abertura seguinte. Janela que cobre o dia inteiro (ou
 * inválida, fim ≤ início) não segura nada. Sem ninguém para receber: `null`.
 */
export function previsaoDoEnvio(e: EntradaDaPrevisao): { comeca: Date; termina: Date } | null {
  if (!Number.isFinite(e.pessoas) || e.pessoas <= 0) return null;
  const passo = Math.max(0, ((e.intervalo.min + e.intervalo.max) / 2) * 1000);
  const { inicio: abre, fim: fecha } = e.janela;
  const semJanela = fecha <= abre || (abre <= 0 && fecha >= 24);

  try {
    let t = semJanela ? e.inicio.getTime() : ajustarParaAJanela(e.inicio.getTime(), abre, fecha, e.fuso);
    const comeca = t;
    let restantes = Math.floor(e.pessoas) - 1;
    if (semJanela || passo === 0) {
      return { comeca: new Date(comeca), termina: new Date(t + restantes * passo) };
    }
    while (restantes > 0) {
      // Quantas das próximas cabem antes do fechamento de hoje (fechamento exclusivo).
      const fechamento = fechamentoDoDia(t, fecha, e.fuso);
      const cabem = Math.max(0, Math.ceil((fechamento - t) / passo) - 1);
      if (cabem >= restantes) {
        t += restantes * passo;
        restantes = 0;
        break;
      }
      t += cabem * passo;
      restantes -= cabem;
      // A seguinte cairia fora: espera a abertura seguinte.
      t = ajustarParaAJanela(t + passo, abre, fecha, e.fuso);
      restantes -= 1;
    }
    return { comeca: new Date(comeca), termina: new Date(t) };
  } catch {
    return null;
  }
}

/** O próprio instante, se cair na janela; senão, a abertura seguinte. */
function ajustarParaAJanela(ms: number, abre: number, fecha: number, fuso: string): number {
  const w = paredeNoFuso(new Date(ms), fuso);
  if (w.hora >= abre && w.hora < fecha) return ms;
  const amanha = w.hora >= fecha ? 1 : 0;
  const dia = new Date(Date.UTC(w.ano, w.mes - 1, w.dia + amanha));
  return instanteDaParede(dia.getUTCFullYear(), dia.getUTCMonth() + 1, dia.getUTCDate(), abre, 0, fuso).getTime();
}

/** O fechamento da janela no dia (de parede) do instante. */
function fechamentoDoDia(ms: number, fecha: number, fuso: string): number {
  const w = paredeNoFuso(new Date(ms), fuso);
  const dia = new Date(Date.UTC(w.ano, w.mes - 1, w.dia + (fecha >= 24 ? 1 : 0)));
  return instanteDaParede(
    dia.getUTCFullYear(),
    dia.getUTCMonth() + 1,
    dia.getUTCDate(),
    fecha >= 24 ? 0 : fecha,
    0,
    fuso,
  ).getTime();
}
