/**
 * A poda de `automacao_avisos_enviados` (migration 1271, D-261): impressões com
 * mais de `RETENCAO_DOS_AVISOS_MS` (2 dias). O envio do aviso em texto já poda a
 * própria organização, mas só quando há um próximo aviso; esta é a poda que não
 * depende disso. Roda dentro do cron `data-retention`, em lotes; erro sobe para
 * quem chama nomear a falha.
 */
import { RETENCAO_DOS_AVISOS_MS } from "./aviso-na-ingestao";

export const LOTE_DOS_AVISOS_ENVIADOS = 500;
export const MAX_LOTES_DOS_AVISOS_ENVIADOS = 20;

export interface PodaDosAvisosEnviadosDb {
  /** Apaga até `lote` linhas com `created_at < antesDe` e devolve quantas apagou. */
  apagar(antesDe: string, lote: number): Promise<{ data: number | null; error: { message: string } | null }>;
}

export interface ResultadoDaPodaDosAvisosEnviados {
  avisos_enviados_apagados: number;
  avisos_enviados_tem_resto: boolean;
}

export async function podarAvisosEnviadosVencidos(
  db: PodaDosAvisosEnviadosDb,
  agora: number = Date.now(),
): Promise<ResultadoDaPodaDosAvisosEnviados> {
  const corte = new Date(agora - RETENCAO_DOS_AVISOS_MS).toISOString();
  const resultado: ResultadoDaPodaDosAvisosEnviados = {
    avisos_enviados_apagados: 0,
    avisos_enviados_tem_resto: false,
  };
  for (let i = 0; i < MAX_LOTES_DOS_AVISOS_ENVIADOS; i += 1) {
    const { data, error } = await db.apagar(corte, LOTE_DOS_AVISOS_ENVIADOS);
    if (error) throw new Error(`automacao_avisos_enviados: ${error.message}`);
    const n = data ?? 0;
    resultado.avisos_enviados_apagados += n;
    // Lote incompleto = a ponta velha acabou.
    if (n < LOTE_DOS_AVISOS_ENVIADOS) return resultado;
  }
  resultado.avisos_enviados_tem_resto = true;
  return resultado;
}
