/**
 * A poda do registro de e-mails enviados (migration 1033): linhas com mais de 90 dias.
 * Roda dentro do cron `data-retention`, em lotes; erro sobe para quem chama nomear a falha.
 */
import { RETENCAO_DO_LOG_DE_EMAIL_DIAS } from "./log-de-envio";

export const LOTE_DO_LOG_DE_EMAIL = 500;
export const MAX_LOTES_DO_LOG_DE_EMAIL = 20;

export interface PodaDoLogDeEmailDb {
  vencidos(antesDe: string, lote: number): Promise<{ data: { id: string }[] | null; error: { message: string } | null }>;
  apagar(ids: string[]): Promise<{ data: number | null; error: { message: string } | null }>;
}

export interface ResultadoDaPodaDoLogDeEmail {
  emails_log_apagados: number;
  emails_log_tem_resto: boolean;
  retencao_emails_log_dias: number;
}

export async function podarLogDeEmailVencido(
  db: PodaDoLogDeEmailDb,
  agora: number = Date.now(),
): Promise<ResultadoDaPodaDoLogDeEmail> {
  const corte = new Date(agora - RETENCAO_DO_LOG_DE_EMAIL_DIAS * 86_400_000).toISOString();
  const resultado: ResultadoDaPodaDoLogDeEmail = {
    emails_log_apagados: 0,
    emails_log_tem_resto: false,
    retencao_emails_log_dias: RETENCAO_DO_LOG_DE_EMAIL_DIAS,
  };
  for (let i = 0; i < MAX_LOTES_DO_LOG_DE_EMAIL; i += 1) {
    const { data, error } = await db.vencidos(corte, LOTE_DO_LOG_DE_EMAIL);
    if (error) throw new Error(`email_send_log: ${error.message}`);
    const linhas = data ?? [];
    if (linhas.length === 0) return resultado;
    const { data: apagados, error: erroDaLinha } = await db.apagar(linhas.map((l) => l.id));
    if (erroDaLinha) throw new Error(`email_send_log: ${erroDaLinha.message}`);
    resultado.emails_log_apagados += apagados ?? 0;
    if (linhas.length < LOTE_DO_LOG_DE_EMAIL) return resultado;
  }
  resultado.emails_log_tem_resto = true;
  return resultado;
}
