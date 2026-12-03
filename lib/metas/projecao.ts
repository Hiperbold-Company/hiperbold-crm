/**
 * Projeção da meta até o fim da janela, no ritmo medido até agora (portado do
 * repositório oficial, `lib/metrics/meta-em-valor.ts`). Módulo puro.
 *
 * `realizado / fração decorrida`. `null` quando não há o que projetar: janela
 * que ainda não começou (nada medido) ou que já terminou (o número final é o
 * próprio realizado — projetar seria repetir). Zero realizado projeta zero.
 */
export function projetarFimDaJanela(params: {
  realizado: number;
  janela: { from: string; to: string };
  agora: Date;
}): number | null {
  const { realizado, janela, agora } = params;
  const de = Date.parse(janela.from);
  const ate = Date.parse(janela.to);
  const agoraMs = agora.getTime();
  if (!Number.isFinite(de) || !Number.isFinite(ate) || ate <= de) return null;
  if (agoraMs < de || agoraMs >= ate) return null;
  const fracao = (agoraMs - de) / (ate - de);
  if (fracao <= 0) return null;
  return Math.round(realizado / fracao);
}
