"use client";

import Link from "next/link";

import { useT } from "@/hooks/i18n/useT";
import { usePrevisaoFunil } from "@/hooks/metrics/usePrevisaoFunil";
import type { Balde } from "@/lib/leads/previsao";
import { rotuloPorQuantidade } from "@/lib/metrics/meta-do-mes";
import { formatValorDoNegocio } from "@/lib/money";
import { useMarcaDasMetricas } from "@/lib/redesign/metricas";
import { CalendarX } from "@/lib/ui/icons";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";

/**
 * Painel "Previsão" de `/app/metrics` (issue #1535) — mês × moeda.
 *
 * Duas regras de honestidade que a apresentação não pode quebrar:
 *
 * 1. **Moeda diferente não soma.** Cada moeda tem a sua coluna de saldo; não
 *    existe total único na tela, porque não existe na regra
 *    (`lib/leads/previsao.ts`).
 * 2. **"Sem data" e "sem probabilidade" aparecem.** São o que falta calibrar,
 *    não zero: somá-los em silêncio faria a promessa sumir com o valor que não
 *    foi contado.
 * 3. **O vencido é recorte da tabela, não soma nova.** O bloco diz isso por
 *    escrito, porque o mesmo valor já está nos meses.
 */
export function PrevisaoPanel() {
  const t = useT();
  const rd = useMarcaDasMetricas();
  const { data, isLoading, isError } = usePrevisaoFunil();

  if (isLoading) {
    return (
      <Card data-rd-metricas={rd("previsao")}>
        <CardHeader>
          <CardTitle className="text-sm font-semibold">{t("Previsão")}</CardTitle>
        </CardHeader>
        <CardContent>
          <p className="text-sm text-muted-foreground">{t("Carregando…")}</p>
        </CardContent>
      </Card>
    );
  }

  if (isError || !data) {
    return (
      <Card data-rd-metricas={rd("previsao")}>
        <CardHeader>
          <CardTitle className="text-sm font-semibold">{t("Previsão")}</CardTitle>
        </CardHeader>
        <CardContent>
          <p className="text-sm text-destructive">{t("Erro ao carregar a previsão.")}</p>
        </CardContent>
      </Card>
    );
  }

  const vazia =
    data.meses.length === 0 &&
    data.sem_data.length === 0 &&
    data.sem_probabilidade.length === 0;

  // O código da moeda só vai na frente quando há mais de uma: com uma só, o
  // símbolo do valor já diz.
  const moedas = new Set(
    [...data.meses, ...data.sem_data, ...data.sem_probabilidade].map((b) => b.moeda),
  );
  const linha = (chave: string, balde: Balde, comPonderado: boolean) => (
    <p key={`${chave}-${balde.moeda}`} data-rd-metricas={rd("previsao-linha")} className="text-sm tabular-nums">
      {moedas.size > 1 ? `${balde.moeda}: ` : ""}
      {comPonderado
        ? `${formatValorDoNegocio(balde.ponderado_cents, balde.moeda)} ${t("ponderado")} · `
        : ""}
      {t("bruto")} {formatValorDoNegocio(balde.bruto_cents, balde.moeda)} · {balde.n}{" "}
      {rotuloPorQuantidade(balde.n, t("negócio"), t("negócios"))}
    </p>
  );

  return (
    <Card data-rd-metricas={rd("previsao")}>
      <CardHeader>
        <CardTitle className="text-sm font-semibold">{t("Previsão")}</CardTitle>
        <p className="text-xs text-muted-foreground">
          {data.fonte === "ia_quando_houver"
            ? t("Chance vinda da inteligência artificial quando existe, e da etapa quando não.")
            : t("Chance de fechamento definida em cada etapa do funil.")}
        </p>
      </CardHeader>
      <CardContent className="space-y-4">
        {vazia ? (
          <p className="text-sm text-muted-foreground">
            {t("Nenhum negócio aberto com valor neste funil.")}
          </p>
        ) : null}

        {/* A caixa que rola é a da tabela, não a tela: cinco colunas de valor em
            reais não quebram linha e passam dos 390px do celular. */}
        {data.meses.length > 0 && (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-border text-left text-xs text-muted-foreground">
                  <th className="py-1 font-medium">{t("Mês")}</th>
                  <th className="py-1 font-medium">{t("Moeda")}</th>
                  <th className="py-1 text-right font-medium">{t("Ponderado")}</th>
                  <th className="py-1 text-right font-medium">{t("Bruto")}</th>
                  <th className="py-1 text-right font-medium">{t("Negócios")}</th>
                </tr>
              </thead>
              <tbody>
                {data.meses.map((faixa) => (
                  <tr key={`${faixa.moeda}-${faixa.mes}`} className="border-b border-border/50">
                    <td className="py-1 tabular-nums">{faixa.mes}</td>
                    <td className="py-1">{faixa.moeda}</td>
                    <td className="py-1 text-right tabular-nums">
                      {formatValorDoNegocio(faixa.ponderado_cents, faixa.moeda)}
                    </td>
                    <td className="py-1 text-right tabular-nums text-muted-foreground">
                      {formatValorDoNegocio(faixa.bruto_cents, faixa.moeda)}
                    </td>
                    <td className="py-1 text-right tabular-nums">{faixa.n}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        {data.vencidos.length > 0 && (
          <div
            data-testid="previsao-vencidos"
            data-rd-metricas={rd("previsao-aviso")}
            className="flex gap-2 rounded-md border-l-[3px] border-warning bg-warning-bg px-3 py-2.5 text-warning-fg"
          >
            <CalendarX size={16} className="mt-0.5 shrink-0" aria-hidden />
            <div className="min-w-0 flex-1 space-y-1">
              <div className="flex flex-col gap-x-3 md:flex-row md:items-baseline md:justify-between">
                <p className="text-xs font-medium text-text">{t("Data prevista já passou")}</p>
                {/* O mesmo filtro "Apenas atrasados" do quadro (`lib/kanban/filters.ts`). */}
                <Link
                  href={`/app/pipelines/${data.pipeline_id}?overdue=1`}
                  className="order-last inline-flex items-center text-xs text-accent hover:underline max-md:min-h-11 md:order-none"
                >
                  {t("Ver no funil")}
                </Link>
              </div>
              <p className="text-xs text-text-muted">
                {t(
                  "Estes negócios já estão somados nos meses acima. Atualize a data ou a etapa para a previsão ficar certa.",
                )}
              </p>
              {data.vencidos.map((balde) => linha("vencidos", balde, true))}
            </div>
          </div>
        )}

        {data.sem_data.length > 0 && (
          <div className="text-sm">
            <p className="text-xs font-medium text-muted-foreground">
              {t("Sem data prevista — entram, mas sem mês no cronograma")}
            </p>
            {data.sem_data.map((balde) => linha("sem-data", balde, true))}
          </div>
        )}

        {data.sem_probabilidade.length > 0 && (
          <div className="text-sm">
            <p className="text-xs font-medium text-muted-foreground">
              {t("Sem chance definida na etapa — falta calibrar")}
            </p>
            {data.sem_probabilidade.map((balde) => linha("sem-prob", balde, false))}
          </div>
        )}
      </CardContent>
    </Card>
  );
}
