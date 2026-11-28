/**
 * O período imediatamente anterior, do mesmo tamanho, e o texto da variação.
 *
 * Saiu de `AbaNegocios.tsx` para as abas de Métricas e o Faturamento dividirem
 * a MESMA regra: período anterior sem base (zero) não vira "100%" — vira
 * ausência (`null`), e a tela mostra "—".
 */

/**
 * A query do período imediatamente anterior, do mesmo tamanho: [from - (to - from), from).
 * Só os dois limites mudam; funil e atendente seguem o filtro.
 */
export function queryDoPeriodoAnterior(
  query: string,
  janela: { from: string; to: string },
): string {
  const from = new Date(janela.from).getTime();
  const to = new Date(janela.to).getTime();
  const p = new URLSearchParams(query);
  p.set("from", new Date(from - (to - from)).toISOString());
  p.set("to", new Date(from).toISOString());
  return p.toString();
}

/** "+11,2% vs. período anterior"; `null` sem base (período anterior zerado). Perder mais é pior, então `subirEMau` inverte o tom. */
export function textoDaVariacao(
  pct: number | null,
  subirEMau: boolean,
  tag: string,
  sufixo: string,
): { texto: string; bom: boolean } | null {
  if (pct === null) return null;
  const n = new Intl.NumberFormat(tag, {
    maximumFractionDigits: 1,
    signDisplay: "exceptZero",
  }).format(pct);
  return { texto: `${n}% ${sufixo}`, bom: subirEMau ? pct <= 0 : pct >= 0 };
}

const DIA = 86_400_000;
const DATA = /^\d{4}-\d{2}-\d{2}$/;

const soDia = (ms: number) => new Date(ms).toISOString().slice(0, 10);

/**
 * O período anterior de um intervalo de DIAS (AAAA-MM-DD, extremos incluídos),
 * com o mesmo número de dias, terminando na véspera de `de`. Aritmética em UTC
 * sobre texto puro: o dia não anda com o fuso. `null` para data inválida ou
 * invertida.
 */
export function periodoAnteriorDeDias(de: string, ate: string): { de: string; ate: string } | null {
  if (!DATA.test(de) || !DATA.test(ate)) return null;
  const ini = Date.parse(`${de}T00:00:00Z`);
  const fim = Date.parse(`${ate}T00:00:00Z`);
  if (Number.isNaN(ini) || Number.isNaN(fim) || ini > fim) return null;
  const dias = Math.round((fim - ini) / DIA) + 1;
  const anteriorAte = ini - DIA;
  return { de: soDia(anteriorAte - (dias - 1) * DIA), ate: soDia(anteriorAte) };
}
