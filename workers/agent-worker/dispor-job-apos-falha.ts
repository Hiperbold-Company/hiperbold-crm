import type { Pool } from "pg";
import type { Logger } from "@/lib/agent-engine/obs/logger";
import { claimOfJob } from "@/lib/agent-engine/queue/claim";
import { cancelJob, failJob, type JobRow } from "@/lib/agent-engine/queue/queue";
import { avisarRespostaDeCasoObsoleto } from "@/lib/atendimento/aviso-caso-obsoleto";
import { avisarRetomadaSemEnvio } from "@/lib/atendimento/aviso-retomada-sem-envio";
import { descartarFollowupObsoleto } from "@/lib/atendimento/descartar-followup-obsoleto";
import { StaleServiceBoundaryError } from "@/lib/atendimento/fronteira";

/** Disposição usada pelo catch real do worker, sem iniciar seus loops no teste.
 * O lease original protege toda escrita; nunca cancela o trabalho de outro ciclo.
 */
export async function disporJobAposFalha(
  pool: Pool,
  job: JobRow,
  workerId: string,
  error: unknown,
  terminal: boolean,
  log: Pick<Logger, "warn">,
): Promise<void> {
  if (
    error instanceof StaleServiceBoundaryError &&
    job.kind === "case_reply_turn" &&
    typeof job.payload.case_id === "string"
  ) {
    await avisarRespostaDeCasoObsoleto(pool, job.organization_id, job.payload.case_id);
  }
  if (error instanceof StaleServiceBoundaryError && job.kind === "followup_turn") {
    await descartarFollowupObsoleto(pool, job, workerId, log);
  } else {
    // Sem o carimbo, cancelar ou falhar casaria com o claim novo de outra execução deste
    // worker (`carimboExigido`): nada é gravado, e o reaper decide.
    const claim = claimOfJob(job);
    if (!claim) {
      log.warn("job sem carimbo do claim: nada gravado, o reaper decide", { job_id: job.id, kind: job.kind });
      return;
    }
    if (terminal) {
      const reason = error instanceof Error ? error.message : String(error);
      await cancelJob(pool, job.id, workerId, (reason.split("\n", 1)[0] ?? "").slice(0, 300), claim.acquired_at);
    } else {
      await failJob(pool, job.id, workerId, error, claim.acquired_at);
    }
  }
  if (terminal) await avisarRetomadaSemEnvio(pool, job, { concluido: false }, log);
}
