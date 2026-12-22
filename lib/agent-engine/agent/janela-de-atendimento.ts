/**
 * Horário de funcionamento do agente — a regra que a tela oferecia e ninguém lia.
 *
 * ## O defeito que este arquivo existe para consertar
 *
 * `TriggerEditor.tsx` mostra "Só atender em horário de funcionamento" com fuso,
 * início, fim e dias da semana, e grava tudo em
 * `ai_agent_versions.trigger_config.filters.business_hours`. O ÚNICO leitor
 * desse campo era `lib/ai/dispatcher/triggers.ts` — o dispatcher legado, que
 * hoje é NO-OP permanente (`app/api/v1/cron/agent-dispatcher/route.ts`). O
 * runtime vivo (`lib/agent-engine`) nunca soube que o campo existia.
 *
 * Resultado medido numa instalação real (2026-08-18): a versão publicada dizia
 * 08:00–18:00, seg–sex, e o agente respondia 21:55 de uma terça — porque nada
 * consultava a janela. Um controle que a tela oferece e o código ignora mente
 * para quem configurou; é o mesmo defeito que o `HANDOFF-followup-vivo.md`
 * cataloga como "o tempo adaptativo é decorativo".
 *
 * ## Por que ADIAR, e não descartar
 *
 * O dispatcher morto tratava "fora da janela" como `no_match`: a mensagem
 * simplesmente não era respondida, nunca. Aqui o turno é REAGENDADO para a
 * abertura da janela — quem escreveu às 22h é atendido às 8h, e não no
 * esquecimento. Silêncio permanente é o modo de falha que este repo já pagou
 * caro; a janela pode atrasar a resposta, não pode sumir com ela.
 *
 * ## Falha ABERTA, sempre
 *
 * `trigger_config` é jsonb livre: fuso inválido, horário torto, dias vazios,
 * shape estranho — tudo devolve `null` (sem janela), e sem janela o agente
 * responde. A direção segura aqui é o contrário da doutrina de tools: uma
 * config quebrada não pode virar mordaça.
 */

/** Horário de um dia da semana dentro de `horario_por_dia`. */
export interface HorarioDoDiaDaSemana {
  /** `HH:MM` local. */
  start: string;
  /**
   * `HH:MM` local. `end < start` termina no dia SEGUINTE e pertence ao dia em
   * que começa; `end == start` é o dia inteiro (24 h a partir de `start`).
   */
  end: string;
}

export interface JanelaDeAtendimento {
  /** IANA (`America/Sao_Paulo`). Inválido ⇒ a janela inteira é descartada. */
  timezone: string;
  /** `HH:MM` local. Com `horarioPorDia`, é só espelho para leitura antiga. */
  start: string;
  /**
   * `HH:MM` local. Sem `horarioPorDia`, sempre MAIOR que `start` (ver
   * `lerJanelaDeAtendimento`). Com `horarioPorDia`, é só espelho.
   */
  end: string;
  /** 0=domingo … 6=sábado, sem repetição. Com `horarioPorDia`, é só espelho. */
  weekdays: number[];
  /**
   * A GRADE da semana (`business_hours.horario_por_dia`): chave = dia (0=domingo
   * … 6=sábado), valor = o horário daquele dia. Quando existe, é a ÚNICA fonte:
   * dia fora da grade está fechado, e `start`/`end`/`weekdays` são ignorados (a
   * tela os grava como espelho, para leitores antigos).
   *
   * Ausente = a versão foi gravada antes da grade: vale o par de sempre, com as
   * mesmas regras de antes — inclusive a de recusar `end <= start`, que hoje faz
   * esse agente responder a qualquer hora. Mudar isso em silêncio faria uma
   * versão publicada passar a se calar sem ninguém ter salvo nada; quem conserta
   * é a tela, que grava a grade no próximo salvar.
   */
  horarioPorDia?: Partial<Record<number, HorarioDoDiaDaSemana>>;
}

const HORA_RX = /^([01][0-9]|2[0-3]):([0-5][0-9])$/;

function minutosDe(hhmm: string): number | null {
  const m = HORA_RX.exec(hhmm);
  if (m === null) return null;
  return Number(m[1]) * 60 + Number(m[2]);
}

/**
 * Extrai a janela de `trigger_config` (jsonb livre da versão publicada).
 * `null` = sem janela declarada OU declarada de forma que não dá para obedecer.
 */
export function lerJanelaDeAtendimento(triggerConfig: unknown): JanelaDeAtendimento | null {
  if (typeof triggerConfig !== 'object' || triggerConfig === null) return null;
  const filters = (triggerConfig as { filters?: unknown }).filters;
  if (typeof filters !== 'object' || filters === null) return null;
  const bh = (filters as { business_hours?: unknown }).business_hours;
  if (typeof bh !== 'object' || bh === null) return null;

  const { timezone, start, end, weekdays, horario_por_dia: gradeCrua } = bh as {
    timezone?: unknown;
    start?: unknown;
    end?: unknown;
    weekdays?: unknown;
    horario_por_dia?: unknown;
  };
  if (typeof timezone !== 'string' || timezone.trim() === '') return null;
  if (typeof start !== 'string' || typeof end !== 'string') return null;

  const inicio = minutosDe(start);
  const fim = minutosDe(end);
  if (inicio === null || fim === null) return null;

  // A GRADE vem antes do par: com ela, o par é espelho e não pode derrubar a
  // janela. Grade torta (chave fora de 0–6, HH:MM inválido, shape estranho) ⇒
  // janela inteira descartada — falha aberta, como o resto do arquivo.
  const grade = lerGrade(gradeCrua);
  if (grade === 'torta') return null;
  if (grade !== null) {
    if (!fusoConhecido(timezone)) return null;
    const dias = Array.isArray(weekdays)
      ? [...new Set(weekdays.filter((d): d is number => Number.isInteger(d) && d >= 0 && d <= 6))]
      : [];
    return { timezone, start, end, weekdays: dias, horarioPorDia: grade };
  }

  // SEM grade: exatamente a regra de antes. Janela que vira a meia-noite no par
  // (22:00–02:00) é recusada — interpretá-la agora mudaria o comportamento de
  // versões já publicadas sem ninguém salvar nada (ver `horarioPorDia`). A virada
  // existe, e mora na grade.
  if (fim <= inicio) return null;

  if (!Array.isArray(weekdays) || weekdays.length === 0) return null;
  const dias = [
    ...new Set(
      weekdays.filter((d): d is number => Number.isInteger(d) && (d as number) >= 0 && (d as number) <= 6),
    ),
  ];
  if (dias.length === 0) return null;

  // Fuso que o ambiente não conhece ⇒ sem janela (falha aberta).
  if (!fusoConhecido(timezone)) return null;

  return { timezone, start, end, weekdays: dias };
}

function fusoConhecido(timezone: string): boolean {
  try {
    relogioLocal(timezone, new Date());
    return true;
  } catch {
    return false;
  }
}

/**
 * `null` = sem grade (ausente, `null` ou `{}`); `'torta'` = declarada de forma
 * ilegível (quem chama descarta a janela inteira).
 */
function lerGrade(
  crua: unknown,
): Partial<Record<number, HorarioDoDiaDaSemana>> | null | 'torta' {
  if (crua === undefined || crua === null) return null;
  if (typeof crua !== 'object' || Array.isArray(crua)) return 'torta';
  const entradas = Object.entries(crua as Record<string, unknown>);
  if (entradas.length === 0) return null;
  const lida: Partial<Record<number, HorarioDoDiaDaSemana>> = {};
  for (const [chave, valor] of entradas) {
    if (!/^[0-6]$/.test(chave)) return 'torta';
    if (typeof valor !== 'object' || valor === null || Array.isArray(valor)) return 'torta';
    const { start: s, end: e } = valor as { start?: unknown; end?: unknown };
    if (typeof s !== 'string' || typeof e !== 'string') return 'torta';
    if (minutosDe(s) === null || minutosDe(e) === null) return 'torta';
    lida[Number(chave)] = { start: s, end: e };
  }
  return lida;
}

/** A janela de UM dia: abre em `inicio` e fecha em `fechar` (pode passar de 1440). */
interface HorarioEfetivo {
  /** Minuto local da abertura, relativo à meia-noite do dia em que começa. */
  inicio: number;
  /** Minuto local do fechamento, relativo à MESMA meia-noite (até 2880). */
  fechar: number;
}

/**
 * O horário que vale num dia (0–6). Com grade, só ela: dia fora da grade está
 * fechado, `end < start` fecha no dia seguinte e `end == start` dura 24 h. Sem
 * grade, o par de sempre nos dias de `weekdays` (já validado com fim > início).
 */
function horarioDoDia(janela: JanelaDeAtendimento, dia: number): HorarioEfetivo | null {
  const par = janela.horarioPorDia
    ? janela.horarioPorDia[dia]
    : janela.weekdays.includes(dia)
      ? { start: janela.start, end: janela.end }
      : undefined;
  if (!par) return null;
  const inicio = minutosDe(par.start);
  const fim = minutosDe(par.end);
  if (inicio === null || fim === null) return null;
  const duracao = fim > inicio ? fim - inicio : fim - inicio + 24 * 60;
  return { inicio, fechar: inicio + duracao };
}

/**
 * A janela está aberta neste minuto local? Olha a de HOJE e a de ONTEM: a
 * janela que vira a meia-noite pertence ao dia em que começa, então a
 * madrugada de terça é coberta pela janela de segunda.
 */
function estaAberta(janela: JanelaDeAtendimento, local: { dia: number; minutos: number }): boolean {
  const hoje = horarioDoDia(janela, local.dia);
  if (hoje && local.minutos >= hoje.inicio && local.minutos < hoje.fechar) return true;
  const ontem = horarioDoDia(janela, (local.dia + 6) % 7);
  const minutosDesdeOntem = local.minutos + 24 * 60;
  return !!ontem && minutosDesdeOntem >= ontem.inicio && minutosDesdeOntem < ontem.fechar;
}

/** Dia da semana (0–6) e minutos desde a meia-noite NO FUSO da janela. */
function relogioLocal(timezone: string, agora: Date): { dia: number; minutos: number } {
  const partes = new Intl.DateTimeFormat('en-US', {
    timeZone: timezone,
    hour12: false,
    weekday: 'short',
    hour: '2-digit',
    minute: '2-digit',
  }).formatToParts(agora);

  const valor = (tipo: Intl.DateTimeFormatPartTypes): string =>
    partes.find((p) => p.type === tipo)?.value ?? '';

  const DIAS: Record<string, number> = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };
  const dia = DIAS[valor('weekday')] ?? 0;
  // 24 é a meia-noite em algumas ICUs com hour12:false — normaliza para 0.
  const hora = Number(valor('hour')) % 24;
  return { dia, minutos: hora * 60 + Number(valor('minute')) };
}

/**
 * `null` = a janela está ABERTA agora (o turno segue). Caso contrário, quantos
 * milissegundos faltam para a próxima abertura — sempre > 0.
 *
 * ponytail: a conta é feita em minutos de relógio de parede, então uma virada de
 * horário de verão dentro do intervalo desloca o alvo em até 1h (o job acorda,
 * reavalia e reagenda — a janela nunca é pulada, só reconferida). Brasil não tem
 * DST hoje; se algum fuso de cliente tiver e a hora importar, o upgrade é somar
 * o offset do dia-alvo, não uma biblioteca inteira.
 */
export function msAteAJanelaAbrir(janela: JanelaDeAtendimento, agora: Date): number | null {
  let local: { dia: number; minutos: number };
  try {
    local = relogioLocal(janela.timezone, agora);
  } catch {
    return null; // falha aberta
  }

  if (estaAberta(janela, local)) return null;

  // A próxima abertura é a primeira positiva andando para a frente: as aberturas
  // de dias seguintes são sempre mais tarde que as de hoje.
  for (let offset = 0; offset <= 7; offset += 1) {
    const horario = horarioDoDia(janela, (local.dia + offset) % 7);
    if (horario === null) continue;
    const minutosAteAbrir = offset * 24 * 60 + horario.inicio - local.minutos;
    if (minutosAteAbrir > 0) return minutosAteAbrir * 60_000;
  }

  return null; // sem dia nenhum aberto: falha aberta
}

/**
 * Início do PERÍODO FECHADO vigente — o instante em que a janela passou de
 * aberta para fechada, o mais recente que já aconteceu (#1926).
 *
 * É a régua de "uma vez por contato por período fechado": o aviso de fora do
 * horário só vale de novo quando a janela ABRIU e FECHOU outra vez. Sem esta
 * função o critério viraria "desde a última mensagem", que não é período nenhum
 * — quem escreve às 22h01 receberia outro aviso às 22h40.
 *
 * A conta é em minutos de relógio de parede, como `msAteAJanelaAbrir`: o Brasil
 * não tem DST hoje e o job reavalia a cada turno, então uma virada de horário
 * desloca o alvo em no máximo 1h em vez de pular o período.
 *
 * `null` = não deu para determinar (fuso/torto/sem candidato em 8 dias) — quem
 * chama NÃO envia aviso, porque sem régua não dá para prometer "só uma vez".
 */
export function inicioDoPeriodoFechado(janela: JanelaDeAtendimento, agora: Date): Date | null {
  let local: { dia: number; minutos: number };
  try {
    local = relogioLocal(janela.timezone, agora);
  } catch {
    return null; // falha aberta: sem relógio local não há período
  }

  // Volta até 8 dias (um ciclo inteiro + 1) procurando o FECHAMENTO mais
  // recente que já passou. Com a grade, um dia pode fechar no dia seguinte (a
  // virada da meia-noite), então o candidato é o de MENOR distância não
  // negativa, e não o primeiro dia achado. Sem grade dá o mesmo de antes: todo
  // dia fecha no mesmo minuto, e o primeiro achado já é o mais recente.
  let maisRecente: number | null = null;
  for (let voltas = 0; voltas <= 7; voltas += 1) {
    const horario = horarioDoDia(janela, (local.dia - voltas + 14) % 7);
    if (horario === null) continue;
    const minutosDesdeOFechamento = local.minutos - horario.fechar + voltas * 24 * 60;
    if (minutosDesdeOFechamento < 0) continue;
    if (maisRecente === null || minutosDesdeOFechamento < maisRecente) {
      maisRecente = minutosDesdeOFechamento;
    }
  }
  if (maisRecente === null) return null;

  // Base no MINUTO cheio: `relogioLocal` conta minutos inteiros, e somar isso
  // a um `agora` com segundos fazia o início herdar os segundos — a chave do
  // aviso mudava a cada mensagem e o "uma vez por período" nunca casava.
  const agoraNoMinuto = Math.floor(agora.getTime() / 60_000) * 60_000;
  return new Date(agoraNoMinuto - maisRecente * 60_000);
}
