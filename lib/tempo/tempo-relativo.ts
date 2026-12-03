/**
 * "há 3 dias", "há 2 horas", "agora" — no idioma da tela, pelo `Intl.RelativeTimeFormat`
 * (sem biblioteca nem dicionário). Abaixo de um minuto é "agora"; de 30 dias para cima, meses.
 */
export function tempoRelativo(iso: string, idioma: string, agora: Date = new Date()): string {
  const segundos = Math.round((new Date(iso).getTime() - agora.getTime()) / 1000);
  const fmt = new Intl.RelativeTimeFormat(idioma, { numeric: "auto" });
  const abs = Math.abs(segundos);
  if (abs < 60) return fmt.format(0, "second");
  if (abs < 3600) return fmt.format(Math.round(segundos / 60), "minute");
  if (abs < 86400) return fmt.format(Math.round(segundos / 3600), "hour");
  if (abs < 30 * 86400) return fmt.format(Math.round(segundos / 86400), "day");
  return fmt.format(Math.round(segundos / (30 * 86400)), "month");
}
