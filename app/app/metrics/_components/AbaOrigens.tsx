"use client";

/**
 * Aba ORIGENS (rastreamento) de Desempenho. Fonte: `GET /api/v1/metrics/origens`
 * (`fn_desempenho_origens`, 0981 e 1099): negócios CRIADOS no período por
 * `custom_fields.utm_source`, `utm_medium` e `utm_campaign`; ganhos e perdidos
 * contam pela data de FECHAMENTO no período. Taxa de ganho = ganhos ÷ criados.
 * Sem UTM = "(sem origem)". A dimensão "Anúncio" (1300) mostra o anúncio do
 * último toque, em ordem de valor ganho (`TabelaPorAnuncio`).
 */
import { useState } from "react";

import { useT } from "@/hooks/i18n/useT";
import { useTagDeIdioma } from "@/hooks/i18n/useLocaleDeData";
import { ErroComRetry } from "@/components/empty/ErroComRetry";
import { useDesempenhoOrigens, type LinhaDeOrigem } from "@/hooks/metrics/useDesempenho";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import { Info } from "@/lib/ui/icons";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { variacaoPercentual } from "@/lib/metrics/desempenho";
import { queryDoPeriodoAnterior, textoDaVariacao } from "@/lib/metrics/periodo-anterior";
import { formatarPercentual } from "@/lib/metrics/formatar-percentual";
import { rotuloPorQuantidade } from "@/lib/metrics/meta-do-mes";
import { formatValorDoNegocio } from "@/lib/money";
import { useMarcaDasMetricas } from "@/lib/redesign/metricas";

import { TabelaPorAnuncio, rotuloDoAnuncio } from "./TabelaPorAnuncio";
import { Alternador, BarrasHorizontais, COR, CartaoKpi, Painel } from "./graficos";

type Dimensao = "source" | "medium" | "campaign" | "ad";

export function AbaOrigens({
  query,
  janela,
}: {
  query: string;
  janela: { from: string; to: string };
}) {
  const t = useT();
  const tag = useTagDeIdioma();
  const rd = useMarcaDasMetricas();
  // Variação contra o período anterior: só com o redesign ligado (desligado,
  // nenhuma requisição nova sai e a aba segue como era).
  const comVariacao = !!rd("kpi");
  const anterior = useDesempenhoOrigens(queryDoPeriodoAnterior(query, janela), comVariacao);
  const [dim, setDim] = useState<Dimensao>("source");
  const { data, isLoading, isError, refetch, isFetching } = useDesempenhoOrigens(query);

  if (isLoading) return <p className="text-sm text-muted-foreground">{t("Carregando…")}</p>;
  if (isError || !data) {
    return (
      <ErroComRetry
        titulo={t("Não foi possível carregar as métricas")}
        onRetry={() => refetch()}
        tentando={isFetching}
      />
    );
  }
  const d = data.data;
  const linhas: LinhaDeOrigem[] =
    dim === "source" ? d.por_source : dim === "medium" ? d.por_medium : d.por_campaign;
  const anuncios = d.por_anuncio ?? [];
  const rotulo = (chave: string | null) => chave ?? t("(sem origem)");
  const comOrigem = d.por_source.filter((l) => l.chave !== null).reduce((s, l) => s + l.total, 0);
  const ganhos = d.por_source.reduce((s, l) => s + l.ganhos, 0);
  const ganhosAnteriores = anterior.data
    ? anterior.data.data.por_source.reduce((soma, l) => soma + l.ganhos, 0)
    : null;
  const variacaoDe = (atual: number, antes: number | null) =>
    comVariacao && antes !== null
      ? textoDaVariacao(variacaoPercentual(atual, antes), false, tag, t("vs. período anterior"))
      : null;
  const valor = (cents: number) =>
    /^[A-Z]{3}$/.test(d.moeda) ? formatValorDoNegocio(cents, d.moeda) : "—";

  return (
    <div className="flex flex-col gap-4">
      <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
        <CartaoKpi
          titulo={t("Negócios criados")}
          valor={d.total.toLocaleString()}
          variacao={variacaoDe(d.total, anterior.data ? anterior.data.data.total : null)}
        />
        <CartaoKpi
          titulo={t("Com origem rastreada")}
          tom="info"
          valor={comOrigem.toLocaleString()}
          detalhe={
            d.total > 0 ? formatarPercentual((comOrigem / d.total) * 100, tag, { casas: 0 }) : "—"
          }
        />
        <CartaoKpi
          titulo={t("Ganhos")}
          tom="ganho"
          valor={ganhos.toLocaleString()}
          variacao={variacaoDe(ganhos, ganhosAnteriores)}
        />
        <CartaoKpi
          titulo={t("Taxa de ganho")}
          tom="ganho"
          valor={d.total > 0 ? formatarPercentual((ganhos / d.total) * 100, tag) : "—"}
        />
      </div>

      <Painel
        titulo={t("Negócios por origem")}
        descricao={t(
          "Negócios criados e ganhos/perdidos no período, pela UTM gravada no negócio. Taxa de ganho = ganhos no período ÷ criados no período.",
        )}
        acoes={
          <div className="flex max-w-full items-center gap-1">
            {/* No celular o seletor rola de lado em vez de quebrar em duas linhas. */}
            <div className="min-w-0 overflow-x-auto whitespace-nowrap [&>div]:w-max">
              <Alternador<Dimensao>
                rotulo={t("Dimensão")}
                valor={dim}
                onChange={setDim}
                opcoes={[
                  { valor: "source", rotulo: t("Origem (utm_source)") },
                  { valor: "medium", rotulo: t("Mídia (utm_medium)") },
                  { valor: "campaign", rotulo: t("Campanha (utm_campaign)") },
                  { valor: "ad", rotulo: t("Anúncio") },
                ]}
              />
            </div>
            <TooltipProvider>
              <Tooltip>
                <TooltipTrigger
                  type="button"
                  aria-label={t(
                    "Pelo anúncio do Meta ou do Google que trouxe o negócio (último toque)",
                  )}
                  className="inline-flex size-6 shrink-0 items-center justify-center text-muted-foreground max-md:size-11"
                >
                  <Info size={14} aria-hidden />
                </TooltipTrigger>
                <TooltipContent>
                  {t("Pelo anúncio do Meta ou do Google que trouxe o negócio (último toque)")}
                </TooltipContent>
              </Tooltip>
            </TooltipProvider>
          </div>
        }
      >
        {dim === "ad" ? (
          <TabelaPorAnuncio linhas={anuncios} valor={valor} tag={tag}>
            <BarrasHorizontais
              cor={COR.primaria}
              linhas={anuncios.slice(0, 15).map((l) => ({
                chave: l.chave ?? "__sem__",
                rotulo: rotuloDoAnuncio(l, t),
                valor: l.total,
                detalhe: `${l.ganhos} ${rotuloPorQuantidade(l.ganhos, t("ganho"), t("ganhos"))}`,
              }))}
            />
          </TabelaPorAnuncio>
        ) : linhas.length === 0 ? (
          <p className="text-sm text-muted-foreground">{t("Nenhum negócio criado no período.")}</p>
        ) : (
          // Lado a lado só quando o cartão comporta as duas metades: a tabela de seis
          // colunas pede ~500px. Medido pela largura do cartão, não da janela, porque
          // a barra lateral muda o que sobra (a 1200px a coluna "Valor ganho" saía cortada).
          <div className="@container">
            <div className="grid gap-6 @min-[64rem]:grid-cols-2">
              <BarrasHorizontais
                cor={COR.primaria}
                linhas={linhas.slice(0, 15).map((l) => ({
                  chave: l.chave ?? "__sem__",
                  rotulo: rotulo(l.chave),
                  valor: l.total,
                  detalhe: `${l.ganhos} ${rotuloPorQuantidade(l.ganhos, t("ganho"), t("ganhos"))}`,
                }))}
              />
              <div
                className="overflow-x-auto"
                data-testid="desempenho-tabela-origens"
                data-rd-metricas={rd("tabela")}
              >
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>{t("Origem")}</TableHead>
                      <TableHead className="text-right">{t("Negócios")}</TableHead>
                      <TableHead className="text-right">{t("Ganhos")}</TableHead>
                      <TableHead className="text-right">{t("Perdidos")}</TableHead>
                      <TableHead className="text-right">{t("Taxa de ganho")}</TableHead>
                      <TableHead className="text-right">{t("Valor ganho")}</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {linhas.map((l) => (
                      <TableRow key={l.chave ?? "__sem__"}>
                        <TableCell className="max-w-48 truncate">{rotulo(l.chave)}</TableCell>
                        <TableCell className="text-right tabular-nums">{l.total}</TableCell>
                        <TableCell className="text-right tabular-nums">{l.ganhos}</TableCell>
                        <TableCell className="text-right tabular-nums">{l.perdidos}</TableCell>
                        <TableCell className="text-right tabular-nums">
                          {l.total > 0 ? formatarPercentual(l.taxa_de_ganho * 100, tag) : "—"}
                        </TableCell>
                        <TableCell className="text-right tabular-nums">
                          {valor(l.valor_ganho_cents)}
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </div>
            </div>
          </div>
        )}
        {d.cortado[dim] ? (
          <p className="text-xs text-muted-foreground">
            {dim === "ad"
              ? t("Mostrando os 50 anúncios com mais valor ganho")
              : t("Mostrando as 50 origens com mais negócios.")}
          </p>
        ) : null}
      </Painel>
    </div>
  );
}
