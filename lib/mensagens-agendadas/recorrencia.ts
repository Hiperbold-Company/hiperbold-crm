/**
 * MENSAGEM AGENDADA QUE SE REPETE — a régua pura (migration 1056).
 *
 * Porte da régua do oficial (1.126, `lib/agendamento-mensagem/recorrencia.ts` e
 * `serie.ts`), adaptado à tabela do fork (`scheduled_messages`, 1017) e ao
 * conversor de fuso que o produto já tem (`lib/agenda/fuso.ts`): o oficial
 * trazia uma segunda cópia de `partesNoFuso`/`instanteDeLocal`, e duas réguas de
 * hora de parede divergem no primeiro horário de verão.
 *
 * Cada ocorrência é calculada a partir do INÍCIO (âncora) + k × passo, na hora
 * de parede do fuso da organização. Calcular pela âncora, e não encadeando a
 * anterior, impede o desvio: uma mensal iniciada dia 31 cai no último dia de
 * fevereiro e volta ao dia 31 em março.
 *
 * ⚠️ A FORMA de `RECORRENCIAS_DA_AGENDADA` e `STATUS_DO_ENVIO_DA_SERIE` é
 * requisito de instrumento: `tests/invariants/vocabulario-banco-x-typescript.test.ts`
 * lê `const X = [...] as const` e compara com os CHECKs da migration 1056.
 */
import { instanteDe, partesNoFuso } from "@/lib/agenda/fuso";

/** O vocabulário do CHECK `scheduled_messages_recorrencia_check`. */
export const RECORRENCIAS_DA_AGENDADA = [
  "nenhuma",
  "diaria",
  "semanal",
  "quinzenal",
  "mensal",
  "trimestral",
  "semestral",
  "anual",
  "a_cada_n_dias",
] as const;
export type RecorrenciaDaAgendada = (typeof RECORRENCIAS_DA_AGENDADA)[number];

/** O vocabulário do CHECK `scheduled_message_envios_status_check`: o desfecho de UMA ocorrência. */
export const STATUS_DO_ENVIO_DA_SERIE = ["enviada", "falhou", "cancelada"] as const;
export type StatusDoEnvioDaSerie = (typeof STATUS_DO_ENVIO_DA_SERIE)[number];

/** Teto de "a cada N dias" (o mesmo do CHECK `scheduled_messages_intervalo_check`). */
export const INTERVALO_MAXIMO_DIAS = 365;

/** A série como a linha a guarda. */
export interface RegraDaSerie {
  recorrencia: RecorrenciaDaAgendada;
  /** Só em `a_cada_n_dias`, inteiro 1–365. */
  intervalo_dias: number | null;
  /** Início, hora de parede `YYYY-MM-DDTHH:MM` no fuso `tz`. */
  inicio_local: string;
  /** Último instante da série, mesma forma. Nulo = sem término. */
  termino_local: string | null;
  tz: string;
}

interface Parede {
  ano: number;
  mes: number;
  dia: number;
  hora: number;
  minuto: number;
}

/** Proteção contra laço sem fim (série diária de 50 anos). */
const LIMITE_DE_OCORRENCIAS = 20_000;

/** `YYYY-MM-DDTHH:MM` → partes. `null` quando a forma não é essa. */
export function lerParede(texto: string | null | undefined): Parede | null {
  if (!texto) return null;
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/.exec(texto);
  if (!m) return null;
  const [ano, mes, dia, hora, minuto] = [m[1], m[2], m[3], m[4], m[5]].map(Number) as [
    number,
    number,
    number,
    number,
    number,
  ];
  if (mes < 1 || mes > 12 || dia < 1 || dia > 31 || hora > 23 || minuto > 59) return null;
  return { ano, mes, dia, hora, minuto };
}

const dois = (n: number) => String(n).padStart(2, "0");

/** O instante como hora de parede `YYYY-MM-DDTHH:MM` no fuso. */
export function paredeDe(instante: Date, tz: string): string {
  const p = partesNoFuso(instante, tz);
  return `${p.ano}-${dois(p.mes)}-${dois(p.dia)}T${dois(p.hora)}:${dois(p.minuto)}`;
}

function instante(p: Parede, tz: string): Date {
  return instanteDe({ ano: p.ano, mes: p.mes, dia: p.dia, hora: p.hora, minuto: p.minuto }, tz);
}

function somaDias(p: Parede, dias: number): Parede {
  const d = new Date(Date.UTC(p.ano, p.mes - 1, p.dia + dias));
  return { ...p, ano: d.getUTCFullYear(), mes: d.getUTCMonth() + 1, dia: d.getUTCDate() };
}

/** Soma meses preservando o dia quando existe; senão, o último dia do mês. */
function somaMeses(p: Parede, meses: number): Parede {
  const total = p.ano * 12 + (p.mes - 1) + meses;
  const ano = Math.floor(total / 12);
  const mes = (total % 12) + 1;
  const ultimoDia = new Date(Date.UTC(ano, mes, 0)).getUTCDate();
  return { ...p, ano, mes, dia: Math.min(p.dia, ultimoDia) };
}

/** Ocorrência de índice k (0 = o próprio início). */
function ocorrencia(ancora: Parede, regra: RegraDaSerie, k: number): Parede {
  switch (regra.recorrencia) {
    case "diaria":
      return somaDias(ancora, k);
    case "semanal":
      return somaDias(ancora, 7 * k);
    case "quinzenal":
      return somaDias(ancora, 14 * k);
    case "mensal":
      return somaMeses(ancora, k);
    case "trimestral":
      return somaMeses(ancora, 3 * k);
    case "semestral":
      return somaMeses(ancora, 6 * k);
    case "anual":
      return somaMeses(ancora, 12 * k);
    case "a_cada_n_dias":
      return somaDias(ancora, (regra.intervalo_dias ?? 1) * k);
    case "nenhuma":
      return ancora;
  }
}

export type MotivoDaRegraInvalida =
  | "recorrencia_desconhecida"
  | "intervalo_dias_invalido"
  | "data_local_invalida"
  | "termino_antes_do_inicio";

/** Confere a regra antes de gravar. `null` = válida. */
export function motivoRegraInvalida(regra: RegraDaSerie): MotivoDaRegraInvalida | null {
  if (!(RECORRENCIAS_DA_AGENDADA as readonly string[]).includes(regra.recorrencia)) return "recorrencia_desconhecida";
  if (regra.recorrencia === "a_cada_n_dias") {
    const n = regra.intervalo_dias;
    if (!Number.isInteger(n) || (n as number) < 1 || (n as number) > INTERVALO_MAXIMO_DIAS) {
      return "intervalo_dias_invalido";
    }
  }
  const inicio = lerParede(regra.inicio_local);
  if (!inicio) return "data_local_invalida";
  if (regra.termino_local) {
    const termino = lerParede(regra.termino_local);
    if (!termino) return "data_local_invalida";
    try {
      if (instante(termino, regra.tz) < instante(inicio, regra.tz)) return "termino_antes_do_inicio";
    } catch {
      return "data_local_invalida";
    }
  }
  return null;
}

/**
 * A próxima ocorrência ESTRITAMENTE depois de `depois`, ou `null` quando a série
 * acabou (passou do término, ou é envio único).
 *
 * Se o cron ficou parado e várias ocorrências venceram, a resposta pula as
 * perdidas: a série não vira uma rajada de mensagens atrasadas.
 */
export function proximaOcorrenciaDepois(regra: RegraDaSerie, depois: Date): Date | null {
  if (regra.recorrencia === "nenhuma") return null;
  const inicio = lerParede(regra.inicio_local);
  if (!inicio) return null;
  const terminoParede = lerParede(regra.termino_local);
  const termino = terminoParede ? instante(terminoParede, regra.tz) : null;

  for (let k = 0; k < LIMITE_DE_OCORRENCIAS; k++) {
    const candidato = instante(ocorrencia(inicio, regra, k), regra.tz);
    if (termino && candidato > termino) return null;
    if (candidato > depois) return candidato;
  }
  return null;
}

/** A linha tem série? (`recorrencia` diferente de `nenhuma` e com início.) */
export function regraDaLinha(linha: {
  recorrencia?: string | null;
  intervalo_dias?: number | null;
  inicio_local?: string | null;
  termino_local?: string | null;
  tz?: string | null;
}): RegraDaSerie | null {
  const recorrencia = linha.recorrencia ?? "nenhuma";
  if (recorrencia === "nenhuma") return null;
  if (!(RECORRENCIAS_DA_AGENDADA as readonly string[]).includes(recorrencia)) return null;
  if (!linha.inicio_local || !linha.tz) return null;
  return {
    recorrencia: recorrencia as RecorrenciaDaAgendada,
    intervalo_dias: linha.intervalo_dias ?? null,
    inicio_local: linha.inicio_local,
    termino_local: linha.termino_local ?? null,
    tz: linha.tz,
  };
}

/**
 * O desfecho de uma ocorrência ENCERRA a série? Sim quando a próxima também não
 * poderia sair, e não por acaso: o contato pediu para não receber, foi
 * anonimizado, a conversa sumiu, ou quem agendou não pode mais responder por
 * ela. Falha de envio, de janela de 24h ou de modelo pula só aquela vez.
 */
export function encerraASerie(desfecho: { status: StatusDoEnvioDaSerie; motivo: string | null }, motivosTerminais: readonly string[]): boolean {
  if (desfecho.status === "enviada") return false;
  return desfecho.motivo !== null && motivosTerminais.includes(desfecho.motivo);
}
