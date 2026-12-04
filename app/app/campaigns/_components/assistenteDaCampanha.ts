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
  corpoDaCampanha,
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
  /** D-251: com imagem, o texto é legenda e passou de 1024. */
  | "legenda"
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

/**
 * "Salvar rascunho": só o mínimo que o POST/PATCH aceita — nome, número,
 * algum critério de público, a LIA do interesse legítimo e um ritmo que o
 * servidor não recusa. Não pede data, horário nem público maior que zero: um
 * rascunho pode ficar pela metade.
 */
export function validarRascunho(c: CamposDaCampanha, ctx: ContextoDoAssistente): ErrosDoPasso {
  const e: ErrosDoPasso = {};
  if (c.nome.trim() === "") e.nome = "nome";
  if (c.canal === "") e.canal = c.tipoEscolhido === null ? "tipo" : "canal";
  if (problemasDoPublico(c).includes("criterio")) e.publico = "criterio";
  if (c.baseLegal === "legitimate_interest" && c.liaRef.trim() === "") e.lia = "lia";
  for (const p of problemasDoRitmo(c, ctx)) {
    if (p === "intervalo") e.intervalo = "intervalo";
    if (p === "janela") e.janela = "janela";
  }
  return e;
}

/** Os campos de RITMO do corpo — os únicos que o PATCH aceita fora do rascunho. */
export const CAMPOS_DE_RITMO_DO_CORPO = [
  "intervalo_segundos",
  "intervalo_variacao_segundos",
  "velocidade",
  "janela_inicio_hora",
  "janela_fim_hora",
  "teto_diario",
  "teto_horario",
] as const;

/**
 * O ritmo da campanha, como o PATCH o recebe depois de preparada (o mesmo
 * recorte do "Salvar ritmo" do detalhe): no oficial vai a velocidade e não o
 * intervalo; no não oficial, o intervalo e não a velocidade.
 */
export function corpoDoRitmo(c: CamposDaCampanha, ehOficial: boolean): Record<string, unknown> {
  const corpo = corpoDaCampanha(c, { ehOficial }) as Record<string, unknown>;
  const ritmo: Record<string, unknown> = {};
  for (const k of CAMPOS_DE_RITMO_DO_CORPO) {
    if (ehOficial && (k === "intervalo_segundos" || k === "intervalo_variacao_segundos")) continue;
    if (!ehOficial && k === "velocidade") continue;
    if (k in corpo) ritmo[k] = corpo[k];
  }
  return ritmo;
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
    if (p === "legenda") e.texto = "legenda";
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

/**
 * O fuso que vale: o informado, se o `Intl` o conhece; vazio, ausente ou
 * desconhecido → `FUSO_PADRAO` (o mesmo padrão do servidor,
 * `DEFAULT_PACING_KNOBS.timezone`). Nunca lança e nunca devolve fuso inválido.
 */
export const FUSO_PADRAO = "America/Sao_Paulo";

const fusosConhecidos = new Map<string, boolean>();

export function fusoValido(fuso: string | null | undefined): string {
  const f = (fuso ?? "").trim();
  if (f === "") return FUSO_PADRAO;
  let ok = fusosConhecidos.get(f);
  if (ok === undefined) {
    try {
      new Intl.DateTimeFormat("en-US", { timeZone: f });
      ok = true;
    } catch {
      ok = false;
    }
    fusosConhecidos.set(f, ok);
  }
  return ok ? f : FUSO_PADRAO;
}

const formatadores = new Map<string, Intl.DateTimeFormat>();

function formatador(fusoPedido: string): Intl.DateTimeFormat {
  const fuso = fusoValido(fusoPedido);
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

/**
 * Dia e mês de um instante no fuso, pelo `Intl` na etiqueta do idioma (nada de
 * `dd/mm` cravado: em inglês é `01/15`). O ano só aparece quando não é o ano
 * corrente (de `agora`, no mesmo fuso).
 */
export function dataCurtaNoFuso(instante: Date, fuso: string, tag: string, agora: Date): string {
  const f = fusoValido(fuso);
  const anoDe = (d: Date) => paredeNoFuso(d, f).ano;
  const comAno = anoDe(instante) !== anoDe(agora);
  const opcoes: Intl.DateTimeFormatOptions = {
    timeZone: f,
    day: "2-digit",
    month: "2-digit",
    ...(comAno ? { year: "numeric" as const } : {}),
  };
  try {
    return new Intl.DateTimeFormat(tag, opcoes).format(instante);
  } catch {
    // Etiqueta que o Intl não conhece: a do ambiente.
    return new Intl.DateTimeFormat(undefined, opcoes).format(instante);
  }
}

interface Parede {
  ano: number;
  mes: number;
  dia: number;
  hora: number;
  minuto: number;
  segundo: number;
}

/** A hora de parede de um instante no fuso (fuso inválido vale como `FUSO_PADRAO`). */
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

/** `AAAA-MM-DD` do instante no fuso (fuso inválido vale como `FUSO_PADRAO`). */
export function dataNoFuso(instante: Date, fuso: string): string | null {
  try {
    const w = paredeNoFuso(instante, fuso);
    return `${String(w.ano).padStart(4, "0")}-${dois(w.mes)}-${dois(w.dia)}`;
  } catch {
    return null;
  }
}

/** `HH:MM` do instante no fuso (fuso inválido vale como `FUSO_PADRAO`). */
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
  /**
   * Teto de mensagens por dia (de parede, no fuso): o menor entre o da
   * campanha, o limite diário do número e o teto do aquecimento. Ausente,
   * nulo ou ≤ 0 = sem teto.
   */
  tetoDiario?: number | null;
  /** Teto de mensagens por hora cheia (de parede, no fuso). Ausente/nulo/≤ 0 = sem teto. */
  tetoHorario?: number | null;
}

/** O menor teto positivo da lista; `null` = nenhum. */
export function menorTeto(...tetos: Array<number | null | undefined>): number | null {
  const validos = tetos.filter((n): n is number => typeof n === "number" && Number.isFinite(n) && n > 0);
  return validos.length > 0 ? Math.floor(Math.min(...validos)) : null;
}

const HORA_MS = 3_600_000;
/** Trava contra laço: nenhuma campanha real passa de tantas horas de envio. */
const MAXIMO_DE_VOLTAS = 200_000;

/**
 * Quando a campanha começa e quando a última mensagem sai.
 *
 * Cada mensagem num instante, separadas pelo intervalo médio. A conta anda de
 * hora cheia em hora cheia (de parede, no fuso): em cada hora saem as que cabem
 * pelo intervalo, limitadas pelo teto por hora, pelo teto do dia e pelas que
 * faltam. Teto da hora batido → a seguinte espera a próxima hora cheia; teto do
 * dia batido → espera a abertura da janela do dia seguinte. Fora de
 * `[inicio, fim)` da janela, espera a abertura seguinte. Janela que cobre o dia
 * inteiro (ou inválida, fim ≤ início) não segura nada.
 *
 * Sem ninguém (ou `pessoas` que não é inteiro ≥ 1) ou passo inválido: `null`.
 */
export function previsaoDoEnvio(e: EntradaDaPrevisao): { comeca: Date; termina: Date } | null {
  if (!Number.isInteger(e.pessoas) || e.pessoas < 1) return null;
  const passo = ((e.intervalo.min + e.intervalo.max) / 2) * 1000;
  if (!Number.isFinite(passo) || passo < 0) return null;
  if (!Number.isFinite(e.inicio.getTime())) return null;
  const fuso = fusoValido(e.fuso);
  const { inicio: abre, fim: fecha } = e.janela;
  const semJanela = !Number.isFinite(abre) || !Number.isFinite(fecha) || fecha <= abre || (abre <= 0 && fecha >= 24);
  const tetoDia = menorTeto(e.tetoDiario);
  const tetoHora = menorTeto(e.tetoHorario);

  const naJanela = (ms: number) => (semJanela ? ms : ajustarParaAJanela(ms, abre, fecha, fuso));

  let t = naJanela(e.inicio.getTime());
  const comeca = t;
  let restantes = e.pessoas;

  // Sem teto: a conta fechada de antes (hora a hora não muda nada).
  if (tetoDia === null && tetoHora === null && (semJanela || passo === 0)) {
    return { comeca: new Date(comeca), termina: new Date(t + (restantes - 1) * passo) };
  }

  let dia = dataNoFuso(new Date(t), fuso);
  let noDia = 0;
  for (let volta = 0; volta < MAXIMO_DE_VOLTAS; volta++) {
    const hoje = dataNoFuso(new Date(t), fuso);
    if (hoje !== dia) {
      dia = hoje;
      noDia = 0;
    }
    const fimDaHora = proximaHoraCheia(t, fuso);
    const cabemPeloPasso = passo === 0 ? Infinity : Math.max(1, Math.ceil((fimDaHora - t) / passo));
    const sobraDoDia = tetoDia === null ? Infinity : tetoDia - noDia;
    const k = Math.min(restantes, cabemPeloPasso, tetoHora ?? Infinity, sobraDoDia);
    restantes -= k;
    noDia += k;
    const ultima = t + (k - 1) * passo;
    if (restantes === 0) return { comeca: new Date(comeca), termina: new Date(ultima) };

    let proximo = ultima + passo;
    if (tetoDia !== null && noDia >= tetoDia) {
      // Teto do dia: a abertura da janela de amanhã (sem janela, a meia-noite).
      proximo = aberturaDoDiaSeguinte(t, semJanela ? 0 : abre, fuso);
    } else if (tetoHora !== null && k >= tetoHora) {
      proximo = Math.max(proximo, fimDaHora);
    }
    t = naJanela(proximo);
  }
  return null;
}

/** O começo da próxima hora cheia (de parede) depois do instante. */
function proximaHoraCheia(ms: number, fuso: string): number {
  const w = paredeNoFuso(new Date(ms), fuso);
  const dentroDaHora = (w.minuto * 60 + w.segundo) * 1000 + (((ms % 1000) + 1000) % 1000);
  return ms - dentroDaHora + HORA_MS;
}

/** A hora `abre` do dia (de parede) seguinte ao do instante. */
function aberturaDoDiaSeguinte(ms: number, abre: number, fuso: string): number {
  const w = paredeNoFuso(new Date(ms), fuso);
  const dia = new Date(Date.UTC(w.ano, w.mes - 1, w.dia + 1));
  return instanteDaParede(dia.getUTCFullYear(), dia.getUTCMonth() + 1, dia.getUTCDate(), abre, 0, fuso).getTime();
}

/** O próprio instante, se cair na janela; senão, a abertura seguinte. */
function ajustarParaAJanela(ms: number, abre: number, fecha: number, fuso: string): number {
  const w = paredeNoFuso(new Date(ms), fuso);
  if (w.hora >= abre && w.hora < fecha) return ms;
  const amanha = w.hora >= fecha ? 1 : 0;
  const dia = new Date(Date.UTC(w.ano, w.mes - 1, w.dia + amanha));
  return instanteDaParede(dia.getUTCFullYear(), dia.getUTCMonth() + 1, dia.getUTCDate(), abre, 0, fuso).getTime();
}
