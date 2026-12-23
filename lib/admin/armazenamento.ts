/**
 * Armazenamento por empresa na tela Uso da Plataforma.
 *
 * Os bytes vêm de `fn_armazenamento_por_empresa()` (soma de `storage.objects`
 * pelo 1º segmento do caminho). O limite é opcional: só existe quando o plano
 * (ou o ajuste da organização) grava a chave `armazenamento_mb` em `limits`.
 * Essa chave NÃO está no conjunto fechado de `lib/billing/planos/limites.ts`,
 * então hoje nenhum plano a traz e a tela mostra só o uso.
 */

const BYTES_POR_MB = 1024 * 1024;

export const CHAVE_DE_LIMITE_DE_ARMAZENAMENTO = "armazenamento_mb";

/** Bytes em MB, com 2 casas. */
export function bytesParaMb(bytes: number): number {
  return Math.round((bytes / BYTES_POR_MB) * 100) / 100;
}

/** Limite em MB lido de um `limits` jsonb solto; ausente, não numérico ou <= 0 vira null. */
export function limiteDeArmazenamentoMb(limits: unknown): number | null {
  if (!limits || typeof limits !== "object") return null;
  const v = (limits as Record<string, unknown>)[CHAVE_DE_LIMITE_DE_ARMAZENAMENTO];
  return typeof v === "number" && Number.isFinite(v) && v > 0 ? v : null;
}

/** % usada do limite, 1 casa; sem limite, null. */
export function percentualDoLimite(usoMb: number, limiteMb: number | null): number | null {
  if (limiteMb == null || limiteMb <= 0) return null;
  return Math.round((usoMb / limiteMb) * 1000) / 10;
}

/** Texto do uso: "12,5 MB" (pt-BR). */
export function formatarMb(mb: number, tag = "pt-BR"): string {
  return `${mb.toLocaleString(tag, { maximumFractionDigits: 2 })} MB`;
}
