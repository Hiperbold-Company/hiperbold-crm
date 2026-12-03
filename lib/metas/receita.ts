/**
 * A meta de RECEITA em dinheiro (migration 1029): conta do progresso e conversão
 * do que o admin digita. Módulo puro — quem lê o banco é a rota.
 *
 * Receita ganha = a parcela "vendido único" (`value_cents` dos negócios `won`
 * com `closed_at` no mês), a mesma de `lib/metrics/valores-do-periodo.ts`;
 * recorrência é outra parcela e nunca entra no mesmo número.
 */

export interface ProgressoDaReceita {
  alvo_cents: number;
  realizado_cents: number;
  /** Arredondado; pode passar de 100 (vendeu acima da meta). */
  percentual: number;
  /** Nunca negativo: passar da meta não vira dívida. */
  falta_cents: number;
  atingida: boolean;
  moeda: string | null;
  /** A leitura do realizado parou no teto de páginas: o realizado é um piso. */
  parcial: boolean;
}

/** A meta de receita de um vendedor no Desempenho (migration 1052). */
export interface ProgressoDaReceitaDoVendedor extends ProgressoDaReceita {
  id: string;
  vendedor_id: string;
  vendedor_nome: string | null;
  /** Projeção da receita até o fim da janela; `null` fora dela. */
  projecao_cents: number | null;
}

/** `null` quando não há meta válida — sem meta não há barra (e não é 0%). */
export function progressoDaReceita(entrada: {
  alvoCents: number | null | undefined;
  realizadoCents: number;
  moeda?: string | null;
  parcial?: boolean;
}): ProgressoDaReceita | null {
  const alvo = entrada.alvoCents;
  if (typeof alvo !== "number" || !Number.isFinite(alvo) || alvo <= 0) return null;
  const realizado = Math.max(0, Math.round(entrada.realizadoCents));
  return {
    alvo_cents: alvo,
    realizado_cents: realizado,
    percentual: Math.round((realizado / alvo) * 100),
    falta_cents: Math.max(0, alvo - realizado),
    atingida: realizado >= alvo,
    moeda: entrada.moeda ?? null,
    parcial: entrada.parcial === true,
  };
}

/**
 * "12.500,50" / "12500.5" / "12500" → centavos. `null` quando não é um valor
 * positivo. O último separador, se tiver 1-2 dígitos depois, é o decimal; o
 * resto é milhar.
 */
export function centavosDoTexto(texto: string): number | null {
  if (texto.includes("-")) return null;
  const limpo = texto.trim().replace(/[^\d.,]/g, "");
  if (!limpo) return null;
  const ultimo = Math.max(limpo.lastIndexOf(","), limpo.lastIndexOf("."));
  const depois = ultimo >= 0 ? limpo.length - ultimo - 1 : 0;
  let inteiro = limpo;
  let decimal = "";
  if (depois >= 1 && depois <= 2) {
    inteiro = limpo.slice(0, ultimo);
    decimal = limpo.slice(ultimo + 1);
  }
  const digitos = inteiro.replace(/[.,]/g, "");
  if (digitos !== "" && !/^\d+$/.test(digitos)) return null;
  const centavos = Number(digitos || "0") * 100 + Number(decimal.padEnd(2, "0") || "0");
  return Number.isSafeInteger(centavos) && centavos > 0 ? centavos : null;
}

/** Centavos → o texto que volta ao campo do formulário ("12500,50"). */
export function textoDosCentavos(centavos: number | null): string {
  if (centavos === null) return "";
  const reais = Math.floor(centavos / 100);
  const resto = centavos % 100;
  return resto === 0 ? String(reais) : `${reais},${String(resto).padStart(2, "0")}`;
}

/** Uma linha da série mensal de receita ganha (a saída de `fn_receita_ganha_mensal`). */
export interface MesDaReceita {
  /** O 1º dia do mês, `YYYY-MM-01`. */
  mes: string;
  receita_cents: number;
  /** A meta da empresa no mês; `null` = sem meta (ou recorte ativo). */
  meta_cents: number | null;
}

function somarMeses(mes: string, delta: number): string {
  const ano = Number(mes.slice(0, 4));
  const indice = Number(mes.slice(5, 7)) - 1 + delta;
  const a = ano + Math.floor(indice / 12);
  const m = ((indice % 12) + 12) % 12;
  return `${a}-${String(m + 1).padStart(2, "0")}-01`;
}

/**
 * Garante `quantos` meses terminando em `mesFim` (`YYYY-MM-01`), do mais antigo ao
 * mais novo, com ZERO onde não houve venda: uma barra ausente leria como "não
 * sei", e o mês sem venda é "vendeu zero". Meses fora da janela são descartados.
 */
export function completarSerieMensal(
  linhas: ReadonlyArray<{
    mes: string;
    receita_cents: number | string | null;
    meta_cents?: number | string | null;
  }>,
  mesFim: string,
  quantos = 12,
): MesDaReceita[] {
  const porMes = new Map(linhas.map((l) => [l.mes.slice(0, 10), l]));
  const saida: MesDaReceita[] = [];
  for (let i = quantos - 1; i >= 0; i--) {
    const mes = somarMeses(mesFim, -i);
    const linha = porMes.get(mes);
    const meta = linha?.meta_cents == null ? null : Number(linha.meta_cents);
    saida.push({
      mes,
      receita_cents: Math.max(0, Number(linha?.receita_cents ?? 0) || 0),
      meta_cents: meta !== null && Number.isFinite(meta) && meta > 0 ? meta : null,
    });
  }
  return saida;
}

/** O 1º dia do mês corrente no calendário do fuso `tz`, como `YYYY-MM-01`. */
export function primeiroDiaDoMesNoFuso(agora: Date, tz: string): string {
  const partes = new Intl.DateTimeFormat("en-CA", {
    timeZone: tz,
    year: "numeric",
    month: "2-digit",
  }).formatToParts(agora);
  const ano = partes.find((p) => p.type === "year")?.value;
  const mes = partes.find((p) => p.type === "month")?.value;
  return `${ano}-${mes}-01`;
}

/** `true` quando o fuso existe (o Postgres levanta erro num nome inválido). */
export function fusoValido(tz: string): boolean {
  try {
    new Intl.DateTimeFormat("en-CA", { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}
