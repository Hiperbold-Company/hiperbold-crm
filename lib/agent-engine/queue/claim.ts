import { StaleServiceBoundaryError } from "@/lib/atendimento/fronteira";
import type { JobRow } from "./queue";
/** Instante textual devolvido pelo UPDATE de claim, preservando microssegundos. */
export interface JobClaim {
  worker_id: string;
  acquired_at: string;
}
export function claimOfJob(
  job: Pick<JobRow, "locked_by" | "claim_acquired_at">,
): JobClaim | undefined {
  return job.locked_by && job.claim_acquired_at
    ? { worker_id: job.locked_by, acquired_at: job.claim_acquired_at }
    : undefined;
}

/**
 * O carimbo do claim para a ESCRITA FINAL do job (`completeJob`, `failJob`,
 * `cancelJob`, `rescheduleJob`). Sem ele essas funções só conferem `locked_by`, que é um
 * por PROCESSO: a escrita de quem perdeu o job casaria com o claim NOVO do mesmo worker.
 * A falta dele não grava nada, como na cerca do envio; quem decide o job é o reaper.
 */
export function carimboExigido(claim: JobClaim | undefined): string {
  if (!claim) throw new StaleServiceBoundaryError();
  return claim.acquired_at;
}
