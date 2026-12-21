/**
 * Mantém a posse de um turno enquanto o handler dele roda (oficial #5926).
 *
 * A posse vale `QUEUE_VISIBILITY_TIMEOUT_MS` (600 s por padrão) e um turno pode
 * passar disso com o worker vivo (modelo lento, laço de ferramentas, espera de
 * mídia). Sem batida, o reaper devolvia o job com a primeira execução ainda
 * falando, e o cliente recebia partes de duas respostas.
 *
 * Quem prova que o worker está vivo é a batida: se o processo cai, ela para junto
 * e o job é recuperado um prazo depois do último sinal de vida.
 *
 * ⚠️ A batida NÃO é `locked_at = now()`: aquela coluna é a marca da aquisição,
 * comparada por igualdade em toda escrita final e na cerca do envio. Ver
 * `renovarLease` em `queue.ts`.
 *
 * A batida tem TETO porque "processo vivo" não é "turno andando": um handler
 * travado renovaria para sempre, e o claim pula contato com job `running`. No
 * padrão (prazo 600 s, batida a cada 200 s, teto 1800 s) a última batida é aos
 * 1600 s, a posse vence aos 2200 s e o reaper devolve o job em cerca de 37 min.
 */
import type { Logger } from '../obs/logger';
import { claimOfJob } from './claim';
import { renovarLease, type JobRow, type Queryable } from './queue';

export interface DepsDoLeaseVivo {
  /** Uma batida. `false` = o job não está mais com esta execução. */
  renovar: () => Promise<boolean>;
  intervaloMs: number;
  /** Depois de quanto tempo do início do handler a batida para. Ausente = sem teto. */
  tetoMs?: number;
  log: Logger;
  jobId?: string;
}

/**
 * Roda `executar` com a batida ligada e a desliga SEMPRE no fim, inclusive em
 * erro. Falha da batida nunca derruba o turno: o pior caso é o de antes (a posse
 * vence). Batida ainda em voo não empilha outra.
 */
export async function comLeaseVivo<T>(
  deps: DepsDoLeaseVivo,
  executar: () => Promise<T>,
): Promise<T> {
  const rotulo = deps.jobId === undefined ? {} : { job_id: deps.jobId };
  const inicio = Date.now();
  let emVoo = false;
  let encerrada = false;

  const encerrar = (): void => {
    encerrada = true;
    clearInterval(timer);
  };

  const bater = async (): Promise<void> => {
    if (emVoo) return;
    if (deps.tetoMs !== undefined && Date.now() - inicio >= deps.tetoMs) {
      encerrar();
      deps.log.warn('turno passou do teto da batida — a posse deixa de ser renovada', {
        ...rotulo,
        teto_ms: deps.tetoMs,
      });
      return;
    }
    emVoo = true;
    try {
      const renovou = await deps.renovar();
      if (!renovou && !encerrada) {
        encerrar();
        deps.log.warn('o job não está mais com esta execução — batida encerrada', rotulo);
      }
    } catch (err) {
      deps.log.warn('batida da posse falhou — turno segue', {
        ...rotulo,
        error: (err instanceof Error ? err.message : String(err)).slice(0, 160),
      });
    } finally {
      emVoo = false;
    }
  };

  const timer = setInterval(() => void bater(), deps.intervaloMs);
  // Não segura o processo aberto no desligamento.
  timer.unref?.();

  try {
    return await executar();
  } finally {
    encerrar();
  }
}

/**
 * A batida do worker para este job, ou `null` quando ele roda sem batida.
 *
 * Só o turno de resposta (`inbound_turn`), como no oficial: os demais tipos
 * seguem com o prazo da fila. Sem carimbo de aquisição também não há batida:
 * só `locked_by` não distingue duas execuções do mesmo processo.
 */
export function batidaDoJob(
  db: Queryable,
  job: Pick<JobRow, 'id' | 'kind' | 'locked_by' | 'claim_acquired_at'>,
  prazoDaPosseMs: number,
  log: Logger,
): DepsDoLeaseVivo | null {
  const claim = claimOfJob(job);
  if (job.kind !== 'inbound_turn' || claim === undefined) return null;
  return {
    renovar: () =>
      renovarLease(db, {
        jobId: job.id,
        workerId: claim.worker_id,
        acquiredAt: claim.acquired_at,
      }),
    intervaloMs: Math.max(1, Math.floor(prazoDaPosseMs / 3)),
    tetoMs: 3 * prazoDaPosseMs,
    log,
    jobId: job.id,
  };
}
