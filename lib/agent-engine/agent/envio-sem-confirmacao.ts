import type pg from "pg";
import type { JobRow } from "../queue/queue";
import { fraseDaFalhaDeCanal } from "@/lib/channels/frases-de-falha";
import { MARCA_DE_ADIAMENTO, MARCA_DE_ESPERA } from "@/lib/messaging/linha-em-espera";

/** Quanto a linha sem marca pode ficar intocada: acima de um envio lento, abaixo do aviso de espera esquecida. */
const LIMITE_SEM_CONFIRMACAO_MIN = 10;

export interface MensagemSemConfirmacao {
  id: string;
  organization_id: string;
  conversation_id: string;
  locale: string | null;
  motivo: string;
}

/**
 * A linha `queued` SEM marca de espera pode ter saído (`linha-em-espera.ts`): nenhum replay
 * a manda, e o job voltava para a fila de minuto em minuto, para sempre. Parada há mais que
 * o limite, ela vira falha, e quem decide reescrever é a equipe: o aviso na Central é de quem
 * chama. `updated_at`, e não a criação: tirar a marca (o claim do vigia) o renova.
 *
 * A que JÁ virou `send_timeout` volta igual: o processo pode ter caído (ou o fecho do job,
 * falhado) depois desta escrita, e o replay do job giraria a chave do ledger e mandaria de
 * novo o que talvez tenha chegado. Por isso quem chama pergunta aqui ANTES de qualquer envio.
 * Devolve `null` quando não há o que encerrar.
 */
export async function falharMensagemSemConfirmacao(
  pool: pg.Pool,
  job: JobRow,
): Promise<MensagemSemConfirmacao | null> {
  const motivo = fraseDaFalhaDeCanal("send_timeout") ?? "";
  const { rows } = await pool.query<Omit<MensagemSemConfirmacao, "motivo">>(
    `update messages m set status='failed', error_code='send_timeout', error_message=$3
       from send_ledger l join organizations o on o.id=l.organization_id
      where l.organization_id=$1 and l.job_id=$2 and l.seq=1
        and m.organization_id=l.organization_id and m.id=l.id
        and m.status='queued' and m.external_id is null
        and m.metadata->>'${MARCA_DE_ESPERA}' is null and m.metadata->>'${MARCA_DE_ADIAMENTO}' is null
        and m.updated_at < now() - make_interval(mins => $4)
      returning m.id, m.organization_id, m.conversation_id, o.locale`,
    [job.organization_id, job.id, motivo, LIMITE_SEM_CONFIRMACAO_MIN],
  );
  if (rows[0]) return { ...rows[0], motivo };
  const { rows: encerradas } = await pool.query<Omit<MensagemSemConfirmacao, "motivo">>(
    `select m.id, m.organization_id, m.conversation_id, o.locale
       from send_ledger l
       join messages m on m.organization_id=l.organization_id and m.id=l.id
       join organizations o on o.id=l.organization_id
      where l.organization_id=$1 and l.job_id=$2 and l.seq=1
        and m.status='failed' and m.error_code='send_timeout'`,
    [job.organization_id, job.id],
  );
  return encerradas[0] ? { ...encerradas[0], motivo } : null;
}
