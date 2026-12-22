/**
 * A GRADE DE HORÁRIO DO AGENTE — o que a tela mostra e o que ela grava.
 *
 * O editor do gatilho tinha um par único (início/fim) e uma fileira de dias. O
 * motor recusava `fim <= início` e, sem janela, a IA respondia a qualquer hora:
 * quem configurava 18:00–08:00 para atender só à noite ganhava um agente 24 h.
 * Agora a tela edita uma grade de 7 dias (`business_hours.horario_por_dia`), em
 * que `fim < início` vira o dia e `fim == início` é o dia inteiro.
 *
 * Contrato de gravação (o motor lê a grade quando ela existe —
 * `lib/agent-engine/agent/janela-de-atendimento.ts`):
 *   - a tela grava a grade, um par por dia ligado;
 *   - `start`/`end`/`weekdays` continuam gravados como ESPELHO para leitores
 *     antigos, e o espelho nunca sai invertido (`fim > início` sempre);
 *   - agente antigo, sem grade, abre com a grade montada do par + dias atuais.
 *
 * Funções puras, sem React: a tela, o formulário e os testes usam as mesmas.
 */

export interface HorarioDoDia {
  /** `HH:MM`. Vazio = o operador apagou o campo (erro de validação na tela). */
  start: string;
  end: string;
}

/** Chave = dia da semana como texto ("0"=domingo … "6"=sábado), como no jsonb. */
export type GradeDeHorario = Record<string, HorarioDoDia>;

export interface HorarioComGrade {
  timezone: string;
  start: string;
  end: string;
  weekdays: number[];
  horario_por_dia?: GradeDeHorario | null;
  notice?: string | null;
}

/** A ordem da tela: começa na segunda, o fim de semana embaixo. */
export const ORDEM_DOS_DIAS = [1, 2, 3, 4, 5, 6, 0] as const;

/**
 * Nome por extenso (linha da grade), no meio da frase ("termina terça") e
 * abreviado (resumo), em português — a tela traduz com `t()`. O "no meio" é uma
 * chave própria porque minúscula não se faz com `toLowerCase()` em toda língua
 * ("Tuesday" continua maiúsculo em inglês).
 */
export const NOME_DO_DIA: Record<number, { longo: string; meio: string; curto: string }> = {
  0: { longo: "Domingo", meio: "domingo", curto: "Dom" },
  1: { longo: "Segunda", meio: "segunda", curto: "Seg" },
  2: { longo: "Terça", meio: "terça", curto: "Ter" },
  3: { longo: "Quarta", meio: "quarta", curto: "Qua" },
  4: { longo: "Quinta", meio: "quinta", curto: "Qui" },
  5: { longo: "Sexta", meio: "sexta", curto: "Sex" },
  6: { longo: "Sábado", meio: "sábado", curto: "Sáb" },
};

const HORA_RX = /^([01][0-9]|2[0-3]):([0-5][0-9])$/;

function minutos(hhmm: string): number | null {
  const m = HORA_RX.exec(hhmm);
  return m === null ? null : Number(m[1]) * 60 + Number(m[2]);
}

export function horaValida(hhmm: string): boolean {
  return minutos(hhmm) !== null;
}

/**
 * A grade que a tela mostra. Com `horario_por_dia` gravado, ela. Sem ele (agente
 * antigo), o par atual copiado para os dias marcados — o operador vê o mesmo que
 * configurou, inclusive o 18:00–08:00 que o motor antigo ignorava.
 */
export function gradeDoHorario(bh: HorarioComGrade): GradeDeHorario {
  const gravada = bh.horario_por_dia;
  if (gravada && Object.keys(gravada).length > 0) return { ...gravada };
  const grade: GradeDeHorario = {};
  for (const dia of bh.weekdays) {
    if (Number.isInteger(dia) && dia >= 0 && dia <= 6) {
      grade[String(dia)] = { start: bh.start, end: bh.end };
    }
  }
  return grade;
}

/**
 * O espelho `start`/`end`/`weekdays` de uma grade. `weekdays` = os dias ligados;
 * o par = o do primeiro dia ligado (seg → dom) que não vira o dia; se todos
 * viram (ou nenhum é legível), `00:00–23:59`. Nunca invertido. Sem dia ligado,
 * mantém o par `anterior` (quem lê só o par vê `weekdays` vazio).
 */
export function espelhoDaGrade(
  grade: GradeDeHorario,
  anterior: { start: string; end: string },
): { start: string; end: string; weekdays: number[] } {
  const ligados = ORDEM_DOS_DIAS.filter((d) => grade[String(d)] !== undefined);
  const weekdays = [...ligados].sort((a, b) => a - b);
  if (ligados.length === 0) {
    const parOk = (minutos(anterior.end) ?? -1) > (minutos(anterior.start) ?? 24 * 60);
    return { ...(parOk ? anterior : { start: "08:00", end: "20:00" }), weekdays };
  }
  for (const dia of ligados) {
    const h = grade[String(dia)]!;
    const i = minutos(h.start);
    const f = minutos(h.end);
    if (i !== null && f !== null && f > i) return { start: h.start, end: h.end, weekdays };
  }
  return { start: "00:00", end: "23:59", weekdays };
}

/** O `business_hours` inteiro para uma grade nova: grade + espelho, resto preservado. */
export function comGrade<T extends HorarioComGrade>(bh: T, grade: GradeDeHorario): T {
  return { ...bh, ...espelhoDaGrade(grade, bh), horario_por_dia: grade };
}

/**
 * O que vai para o servidor ao salvar: sempre com a grade. Agente antigo que o
 * operador nem tocou no horário também sai com ela — é o salvar que faz um
 * 18:00–08:00 antigo passar a valer (a faixa âmbar da tela avisa isso).
 * Idempotente: gravar de novo uma grade já gravada não muda nada.
 */
export function horarioParaGravar<T extends HorarioComGrade>(bh: T | null): T | null {
  if (bh === null) return null;
  return comGrade(bh, gradeDoHorario(bh));
}

export type TipoDoDia = "normal" | "vira-o-dia" | "dia-inteiro" | "invalido";

/** Como o dia se comporta: fim > início, vira o dia, 24 h ou campo vazio/torto. */
export function tipoDoDia(h: HorarioDoDia): TipoDoDia {
  const i = minutos(h.start);
  const f = minutos(h.end);
  if (i === null || f === null) return "invalido";
  if (f === i) return "dia-inteiro";
  return f < i ? "vira-o-dia" : "normal";
}

/** O dia seguinte (0–6). */
export function diaSeguinte(dia: number): number {
  return (dia + 1) % 7;
}

/** Algum dia ligado com hora vazia ou torta? (bloqueia o salvar) */
export function gradeTemHoraInvalida(grade: GradeDeHorario): boolean {
  return Object.values(grade).some((h) => tipoDoDia(h) === "invalido");
}

/**
 * Algum dia passa das 22:00 ou começa antes das 07:00? É quando a janela de
 * resposta do número (Conexões) costuma não cobrir o horário do agente.
 */
export function horarioForaDaJanelaComum(grade: GradeDeHorario): boolean {
  return Object.values(grade).some((h) => {
    const tipo = tipoDoDia(h);
    if (tipo === "invalido") return false;
    if (tipo !== "normal") return true; // vira o dia ou 24 h: passa das 22:00
    return (minutos(h.start) ?? 0) < 7 * 60 || (minutos(h.end) ?? 0) > 22 * 60;
  });
}

/**
 * A versão PUBLICADA tem o defeito antigo? Par com `fim <= início` e sem grade:
 * o motor descarta a janela e a IA responde a qualquer hora, por mais que a tela
 * mostre a virada. Some quando a versão com grade for publicada.
 */
export function publicadaIgnoraOHorario(triggerConfig: unknown): boolean {
  if (typeof triggerConfig !== "object" || triggerConfig === null) return false;
  const filters = (triggerConfig as { filters?: unknown }).filters;
  if (typeof filters !== "object" || filters === null) return false;
  const bh = (filters as { business_hours?: unknown }).business_hours;
  if (typeof bh !== "object" || bh === null) return false;
  const { start, end, horario_por_dia } = bh as {
    start?: unknown;
    end?: unknown;
    horario_por_dia?: unknown;
  };
  if (
    typeof horario_por_dia === "object" &&
    horario_por_dia !== null &&
    Object.keys(horario_por_dia).length > 0
  )
    return false;
  if (typeof start !== "string" || typeof end !== "string") return false;
  const i = minutos(start);
  const f = minutos(end);
  return i !== null && f !== null && f <= i;
}

/** Um grupo do resumo: dias seguidos (na ordem seg → dom) com o mesmo horário. */
export interface GrupoDoResumo {
  dias: number[];
  horario: HorarioDoDia;
  tipo: Exclude<TipoDoDia, "invalido">;
}

/**
 * Os grupos do resumo de uma linha ("seg a sex das 18:00 às 08:00 do dia
 * seguinte e sáb e dom o dia inteiro"). Dias com hora inválida ficam de fora.
 * Sem texto aqui: quem monta a frase é a tela, com `t()`.
 */
export function gruposDoResumo(grade: GradeDeHorario): GrupoDoResumo[] {
  const grupos: GrupoDoResumo[] = [];
  let anteriorNaOrdem: number | null = null;
  for (const dia of ORDEM_DOS_DIAS) {
    const h = grade[String(dia)];
    const tipo = h ? tipoDoDia(h) : "invalido";
    if (!h || tipo === "invalido") {
      anteriorNaOrdem = null;
      continue;
    }
    const ultimo = grupos[grupos.length - 1];
    const mesmo =
      ultimo !== undefined &&
      anteriorNaOrdem !== null &&
      ultimo.dias[ultimo.dias.length - 1] === anteriorNaOrdem &&
      (tipo === "dia-inteiro"
        ? ultimo.tipo === "dia-inteiro"
        : ultimo.horario.start === h.start && ultimo.horario.end === h.end);
    if (mesmo) ultimo.dias.push(dia);
    else grupos.push({ dias: [dia], horario: h, tipo });
    anteriorNaOrdem = dia;
  }
  return grupos;
}
