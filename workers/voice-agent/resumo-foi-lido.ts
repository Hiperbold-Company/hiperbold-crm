/**
 * workers/voice-agent/resumo-foi-lido.ts
 *
 * A TRAVA DO "SIM" NA VOZ confere o CONTEÚDO da leitura, não só a marca da
 * resposta: o modelo pode responder ao pedido de leitura com um "posso
 * confirmar?" sem dizer o horário, e a pessoa diria "sim" a algo que não ouviu.
 *
 * `resumoFoiLido` recebe o horário do preparo (dia, mês, hora e minuto no fuso
 * da organização, os mesmos do rótulo `quando` que a agenda devolve) e a
 * transcrição da resposta que leu, e responde se o DIA e a HORA foram ditos.
 *
 * Determinística e CONSERVADORA: o que não for reconhecível com segurança conta
 * como não lido (o bridge pede a releitura, até o teto, e depois "a equipe
 * confirma"). Formas aceitas, em pt-BR, es e en, com número ou por extenso
 * simples (um a cinquenta e nove, ordinais do dia em inglês):
 *
 * DIA — o número do dia precisa de uma âncora de data:
 *   "dia 9", "9 de dezembro", "9 de diciembre", "9/12", "December 9(th)",
 *   "the 9th of December", "quarta-feira, 9", "miércoles 9", "Wednesday the 9th".
 *   Mês ou dia da semana ditos JUNTO do número têm de bater com o preparo.
 *   Número solto, "amanhã" ou "semana que vem" não contam.
 *
 * HORA — o número precisa de marca de hora ou de "às / a las / at" antes:
 *   "14:00", "14h", "14h30", "14 horas", "14 horas e 30", "às 14", "às 14 e 30",
 *   "duas da tarde", "dos de la tarde", "2 pm", "2:30 p.m.", "2 o'clock",
 *   "nove e meia da manhã", "meio-dia", "meia-noite", "noon", "midnight".
 *   "às duas" sem período só vale para 02:00 — para 14:00 é ambíguo e não conta.
 */

export interface HorarioDoResumo {
  dia: number;
  mes: number;
  hora: number;
  minuto: number;
  /** 0 = domingo … 6 = sábado; null quando o rótulo não trouxe o dia da semana. */
  diaDaSemana: number | null;
}

const DIAS_DA_SEMANA: Record<string, number> = {
  domingo: 0,
  segunda: 1,
  terca: 2,
  quarta: 3,
  quinta: 4,
  sexta: 5,
  sabado: 6,
  lunes: 1,
  martes: 2,
  miercoles: 3,
  jueves: 4,
  viernes: 5,
  sunday: 0,
  monday: 1,
  tuesday: 2,
  wednesday: 3,
  thursday: 4,
  friday: 5,
  saturday: 6,
};

const MESES: Record<string, number> = {
  janeiro: 1, fevereiro: 2, marco: 3, abril: 4, maio: 5, junho: 6, julho: 7, agosto: 8, setembro: 9, outubro: 10,
  novembro: 11, dezembro: 12,
  enero: 1, febrero: 2, marzo: 3, mayo: 5, junio: 6, julio: 7, septiembre: 9, setiembre: 9, octubre: 10,
  noviembre: 11, diciembre: 12,
  january: 1, february: 2, march: 3, april: 4, may: 5, june: 6, july: 7, august: 8, september: 9, october: 10,
  november: 11, december: 12,
};

/** Unidades e dez a dezenove — pt, es e en (inclui os ordinais do dia em inglês). */
const UNIDADES: Record<string, number> = {
  um: 1, uma: 1, primeiro: 1, dois: 2, duas: 2, tres: 3, quatro: 4, cinco: 5, seis: 6, sete: 7, oito: 8, nove: 9,
  dez: 10, onze: 11, doze: 12, treze: 13, catorze: 14, quatorze: 14, quinze: 15, dezesseis: 16, dezessete: 17,
  dezoito: 18, dezenove: 19,
  un: 1, uno: 1, una: 1, primero: 1, dos: 2, cuatro: 4, siete: 7, ocho: 8, nueve: 9, diez: 10, once: 11, doce: 12,
  trece: 13, quince: 15, dieciseis: 16, diecisiete: 17, dieciocho: 18, diecinueve: 19,
  veintiuno: 21, veintiuna: 21, veintidos: 22, veintitres: 23, veinticuatro: 24, veinticinco: 25, veintiseis: 26,
  veintisiete: 27, veintiocho: 28, veintinueve: 29,
  one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12,
  thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17, eighteen: 18, nineteen: 19,
  first: 1, second: 2, third: 3, fourth: 4, fifth: 5, sixth: 6, seventh: 7, eighth: 8, ninth: 9, tenth: 10,
  eleventh: 11, twelfth: 12, thirteenth: 13, fourteenth: 14, fifteenth: 15, sixteenth: 16, seventeenth: 17,
  eighteenth: 18, nineteenth: 19,
};

const DEZENAS: Record<string, number> = {
  vinte: 20, trinta: 30, quarenta: 40, cinquenta: 50,
  veinte: 20, treinta: 30, cuarenta: 40, cincuenta: 50,
  twenty: 20, thirty: 30, forty: 40, fifty: 50, twentieth: 20, thirtieth: 30,
};

const PERIODO_DEPOIS_DO_MEIO_DIA = new Set(["tarde", "noite", "noche", "pm", "afternoon", "evening", "night"]);
const PERIODO_ANTES_DO_MEIO_DIA = new Set(["manha", "manana", "madrugada", "morning", "am"]);
const LIGACAO_DO_PERIODO = new Set(["da", "de", "la", "of", "the", "in"]);

function normalizar(texto: string): string {
  return texto
    .toLowerCase()
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[ºª°]/g, "")
    .replace(/\b([ap])\.\s?m\b\.?/g, " $1m ")
    .replace(/\bo\s?['’]?\s?clock\b/g, " oclock ")
    .replace(/(\d)(am|pm)\b/g, "$1 $2")
    .replace(/\b(\d{1,2})h(\d{2})\b/g, "$1:$2")
    .replace(/\b(\d{1,2})\s?(?:h|hs|hrs)\b/g, "$1 horas")
    .replace(/\b(\d{1,2})(?:st|nd|rd|th)\b/g, "$1")
    // Pausa vira um token "," — separa "dia 9, para as duas" de "quinze para as duas".
    .replace(/[,;.!?¿¡]+/g, " , ")
    .replace(/[^a-z0-9:/,]+/g, " ")
    .trim();
}

/** Palavras de número viram dígitos; "vinte e um" / "twenty one" / "treinta y uno" viram um número só. */
function tokens(texto: string): string[] {
  const crus = normalizar(texto).split(" ").filter((t) => t !== "");
  const saida: string[] = [];
  for (let i = 0; i < crus.length; i++) {
    const t = crus[i]!;
    const dezena = DEZENAS[t];
    if (dezena !== undefined) {
      const ligacao = crus[i + 1] === "e" || crus[i + 1] === "y";
      const unidade = UNIDADES[crus[ligacao ? i + 2 : i + 1] ?? ""];
      if (unidade !== undefined && unidade < 10) {
        saida.push(String(dezena + unidade));
        i += ligacao ? 2 : 1;
      } else {
        saida.push(String(dezena));
      }
      continue;
    }
    const unidade = UNIDADES[t];
    saida.push(unidade !== undefined ? String(unidade) : t);
  }
  return saida;
}

const ehNumero = (t: string | undefined) => t !== undefined && /^\d{1,2}$/.test(t);

interface HoraLida {
  hora: number;
  minuto: number;
  /** Houve marca de hora ("14:00", "horas", "da tarde", "pm", "o'clock"). */
  marcada: boolean;
}

/** A hora que COMEÇA em `t[i]`, lida pelo maior trecho possível. */
function lerHora(t: string[], i: number): HoraLida | null {
  const tok = t[i]!;
  // Meio-dia e meia-noite: com minutos depois ("meio-dia e meia") a hora é outra.
  const meioDia = tok === "meio" && t[i + 1] === "dia";
  if (meioDia || tok === "mediodia" || tok === "noon") {
    return lerMinutos(t, meioDia ? i + 2 : i + 1) ? null : { hora: 12, minuto: 0, marcada: true };
  }
  const meiaNoite = tok === "meia" && t[i + 1] === "noite";
  if (meiaNoite || tok === "medianoche" || tok === "midnight") {
    return lerMinutos(t, meiaNoite ? i + 2 : i + 1) ? null : { hora: 0, minuto: 0, marcada: true };
  }

  let hora: number;
  let minuto = 0;
  let marcada = false;
  let comDoisPontos = false;
  const dp = /^(\d{1,2}):(\d{2})$/.exec(tok);
  if (dp) {
    hora = Number(dp[1]);
    minuto = Number(dp[2]);
    marcada = true;
    comDoisPontos = true;
  } else if (ehNumero(tok)) {
    hora = Number(tok);
  } else {
    return null;
  }

  let j = i + 1;
  if (t[j] === "horas" || t[j] === "hora") {
    marcada = true;
    j++;
  }
  if (!comDoisPontos) {
    const minutos = lerMinutos(t, j);
    if (minutos) {
      minuto = minutos.minuto;
      j = minutos.fim;
    }
  }
  // "las dos menos cuarto" é 13:45, não 14:00.
  if (t[j] === "menos") return null;

  // "o'clock", "en punto" — e depois "da tarde", "de la noche", "in the afternoon", "pm".
  if (t[j] === "oclock") {
    marcada = true;
    j++;
  } else if (t[j] === "en" && t[j + 1] === "punto") {
    marcada = true;
    j += 2;
  }
  let k = j;
  while (k < j + 2 && LIGACAO_DO_PERIODO.has(t[k] ?? "")) k++;
  const periodo = t[k] ?? "";
  if (PERIODO_DEPOIS_DO_MEIO_DIA.has(periodo)) {
    if (hora < 12) hora += 12;
    marcada = true;
  } else if (PERIODO_ANTES_DO_MEIO_DIA.has(periodo)) {
    if (hora === 12) hora = 0;
    marcada = true;
  }

  if (hora > 23 || minuto > 59) return null;
  return { hora, minuto, marcada };
}

/** "e 30", "y media", "e meia", "y cuarto" a partir de `t[j]`; null quando não há minutos. */
function lerMinutos(t: string[], j: number): { minuto: number; fim: number } | null {
  if (t[j] !== "e" && t[j] !== "y" && t[j] !== "and") return null;
  const proximo = t[j + 1];
  if (ehNumero(proximo) && Number(proximo) < 60) {
    const unidade = t[j + 2];
    const fim = unidade === "minutos" || unidade === "minuto" || unidade === "minutes" ? j + 3 : j + 2;
    return { minuto: Number(proximo), fim };
  }
  if (proximo === "meia" || proximo === "media") return { minuto: 30, fim: j + 2 };
  if (proximo === "cuarto") return { minuto: 15, fim: j + 2 };
  return null;
}

/**
 * A hora é a REFERÊNCIA de uma conta, não a hora dita: "quinze para as duas"
 * (13:45), "pras duas" depois de minutos, "half past 2", "quarter to 3".
 */
function horaDeReferencia(t: string[], i: number): boolean {
  const antes = t[i - 1];
  if (antes === "past" || antes === "to") return true;
  // Início da âncora: "para as 2", "pras 2", "para a las 2".
  let a = i - 1;
  if (antes === "las" || antes === "la") a = i - 2;
  if (antes !== "pras") a -= 1;
  const conector = antes === "pras" ? "pras" : t[a];
  if (conector !== "para" && conector !== "pras") return false;
  const minutos = t[(antes === "pras" ? i - 1 : a) - 1];
  return ehNumero(minutos) || minutos === "um" || minutos === "meia";
}

/** "às 14", "a las 2", "at 2". */
function ancoradaComoHora(t: string[], i: number): boolean {
  const antes = t[i - 1];
  if (antes === "as" || antes === "at") return true;
  return (antes === "las" || antes === "la") && t[i - 2] === "a";
}

function horaFoiDita(t: string[], h: HorarioDoResumo): boolean {
  for (let i = 0; i < t.length; i++) {
    const lida = lerHora(t, i);
    if (!lida) continue;
    if (!lida.marcada && !ancoradaComoHora(t, i)) continue;
    if (horaDeReferencia(t, i)) continue;
    if (lida.hora === h.hora && lida.minuto === h.minuto) return true;
  }
  return false;
}

/** Dia da semana dito logo antes do número ("quarta-feira, 9", "Wednesday the 9th"). */
function diaDaSemanaAntes(t: string[], i: number): number | null {
  for (let k = i - 1; k >= 0 && k >= i - 3; k--) {
    const tok = t[k]!;
    const semana = DIAS_DA_SEMANA[tok];
    if (semana !== undefined) return semana;
    if (tok !== "feira" && tok !== "dia" && tok !== "the" && tok !== "el" && tok !== ",") return null;
  }
  return null;
}

function diaFoiDito(t: string[], h: HorarioDoResumo): boolean {
  for (let i = 0; i < t.length; i++) {
    const tok = t[i]!;

    const barra = /^(\d{1,2})\/(\d{1,2})(?:\/\d{2,4})?$/.exec(tok);
    if (barra) {
      if (Number(barra[1]) === h.dia && Number(barra[2]) === h.mes) return true;
      continue;
    }
    if (!ehNumero(tok) || Number(tok) !== h.dia) continue;
    // O número é uma hora ("às 10", "10 horas"): não é o dia.
    const comoHora = lerHora(t, i);
    if (ancoradaComoHora(t, i) || comoHora?.marcada) continue;

    let ancorada = false;
    let mes: number | null = null;
    // "9 de dezembro", "9th of December"
    let k = i + 1;
    if (t[k] === "de" || t[k] === "del" || t[k] === "of") k++;
    if (MESES[t[k] ?? ""] !== undefined) {
      mes = MESES[t[k]!]!;
      ancorada = true;
    }
    // "December 9", "December the 9th"
    const antes = t[i - 1] === "the" ? t[i - 2] : t[i - 1];
    if (mes === null && MESES[antes ?? ""] !== undefined) {
      mes = MESES[antes!]!;
      ancorada = true;
    }
    if (t[i - 1] === "dia") ancorada = true;
    const semana = diaDaSemanaAntes(t, i);
    if (semana !== null) ancorada = true;

    if (!ancorada) continue;
    if (mes !== null && mes !== h.mes) continue;
    if (semana !== null && h.diaDaSemana !== null && semana !== h.diaDaSemana) continue;
    return true;
  }
  return false;
}

/** Dia e hora do preparo foram ditos na transcrição? Na dúvida, NÃO. */
export function resumoFoiLido(horario: HorarioDoResumo, transcricao: string): boolean {
  if (typeof transcricao !== "string" || transcricao.trim() === "") return false;
  const t = tokens(transcricao);
  return diaFoiDito(t, horario) && horaFoiDita(t, horario);
}

/**
 * O horário de um rótulo `quando` da agenda ("segunda-feira 10/11 às 14:00",
 * já no fuso da organização). Null quando o rótulo não está nesse formato.
 */
export function horarioDoQuando(quando: string): HorarioDoResumo | null {
  const m = /^(\S+) (\d{2})\/(\d{2}) às (\d{2}):(\d{2})$/.exec(quando.trim());
  if (!m) return null;
  const [, semanaCrua, dia, mes, hora, minuto] = m;
  const semana = DIAS_DA_SEMANA[normalizar(semanaCrua!).split(" ")[0] ?? ""];
  const h = { dia: Number(dia), mes: Number(mes), hora: Number(hora), minuto: Number(minuto) };
  if (h.dia < 1 || h.dia > 31 || h.mes < 1 || h.mes > 12 || h.hora > 23 || h.minuto > 59) return null;
  return { ...h, diaDaSemana: semana ?? null };
}
