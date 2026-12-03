"use client";

/**
 * Meta do mês e progresso no Desempenho (issue #3025, fatia 1).
 *
 * ─── Por que este painel existe ─────────────────────────────────────────────
 * A tela mostrava só o realizado. Sem ALVO não há percentual, e a comparação
 * mês a mês ficava na cabeça de quem cobra o time. Aqui estão os quatro números,
 * com a MESMA régua de barra do card de funil logo abaixo: o que muda de um
 * painel para o outro é o denominador, não o desenho.
 *
 * ─── Por que o estado chega por prop ────────────────────────────────────────
 * Quem busca é o `MetricsClient` (um pedido só para a tela). O painel recebe
 * carregando/erro/vazio/ok e por isso é medido em DOM sem banco e sem mock de
 * rede — o que precisa de prova aqui é o DESFECHO de cada estado, e o mais
 * importante deles é o VAZIO: "sem meta" é ausência de cadastro, e mostrar
 * `0 de 0` ali seria afirmar que a empresa não vendeu nada.
 *
 * ─── O caso atingido ───────────────────────────────────────────────────────
 * Percentual acima de 100 é informação (vendeu mais do que a meta), mas a barra
 * para em 100% e "quanto falta" fica ausente em vez de negativo: `-7` seria uma
 * dívida que não existe.
 */
import { useT } from "@/hooks/i18n/useT";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import type { ProgressoDaReceita, ProgressoDaReceitaDoVendedor } from "@/lib/metas/receita";
import type { ValoresDoPeriodo } from "@/lib/metrics/valores-do-periodo";
import { mesLegivel } from "@/lib/metas/periodo";
import { MOEDA_PADRAO, formatCents, formatValorDoNegocio } from "@/lib/money";
import { useMarcaDasMetricas } from "@/lib/redesign/metricas";
import Link from "next/link";

export interface MetaDaEmpresa {
  id: string;
  escopo: "empresa" | "funil" | "vendedor";
  pipeline_id: string | null;
  pipeline_nome: string | null;
  /** Dono da meta individual (migration 1052); nulo na da empresa e na do funil. */
  vendedor_id?: string | null;
  vendedor_nome?: string | null;
  /** Projeção até o fim do mês no ritmo medido; `null`/ausente = nada a projetar. */
  projecao?: number | null;
  alvo: number;
  realizado: number;
  percentual: number;
  falta: number;
  atingida: boolean;
}

export type EstadoDaMeta = "carregando" | "erro" | "vazio" | "ok";

interface Props {
  estado: EstadoDaMeta;
  /** O 1º dia do mês da meta, como `YYYY-MM-01`; nulo quando não há meta. */
  periodo: string | null;
  metas: readonly MetaDaEmpresa[];
  /** manager+: mostra a porta do cadastro em Configurações. */
  podeConfigurar: boolean;
  /**
   * As duas parcelas do período (fatia 2, item 1, da #3602). Ausente ou
   * `null` = nada a mostrar (resposta antiga ou leitura ainda sem o bloco).
   */
  valores?: ValoresDoPeriodo | null;
  /**
   * A meta de RECEITA em dinheiro do mês (migration 1029) e o quanto já foi
   * ganho contra ela. `null`/ausente = sem meta de receita: nenhuma barra.
   */
  metaReceita?: ProgressoDaReceita | null;
  /**
   * As metas de RECEITA por vendedor (migration 1052) que quem olha pode ver: o
   * vendedor vê a dele; manager+ vê todas. Aparecem nos dois visuais.
   */
  metasReceitaVendedores?: readonly ProgressoDaReceitaDoVendedor[];
}

export function MetaDoMesPanel({
  estado,
  periodo,
  metas,
  podeConfigurar,
  valores,
  metaReceita,
  metasReceitaVendedores = [],
}: Props) {
  const t = useT();
  const rd = useMarcaDasMetricas();
  const mes = mesLegivel(periodo);
  // De quem é a meta: a empresa, o funil (pelo nome) ou o vendedor (pelo nome).
  const rotulo = (m: MetaDaEmpresa) =>
    m.escopo === "vendedor"
      ? (m.vendedor_nome ?? t("Vendedor sem nome"))
      : m.escopo === "funil"
        ? (m.pipeline_nome ?? t("Funil"))
        : t("Empresa");

  // Redesign, com meta cadastrada: barra compacta numa linha só (título e
  // números à esquerda, barra, percentual) — o cabeçalho do cartão sai, o título
  // passa para dentro da linha.
  const compacta = !!rd("meta") && estado === "ok";

  const linhaDeVendas = (m: MetaDaEmpresa) => (
    <div key={m.id} className="flex items-center gap-4" data-rd-metricas="meta-linha">
      <div className="flex min-w-0 shrink-0 flex-col">
        <span className="truncate text-sm font-semibold">
          {t("Meta do mês")}
          {m.escopo !== "empresa" ? ` · ${rotulo(m)}` : ""}
          {mes ? ` · ${mes}` : ""}
        </span>
        <span className="rd-fs-11 text-muted-foreground">
          <span className="tabular-nums" data-meta="realizado">
            {m.realizado}
          </span>{" "}
          {t("de")}{" "}
          <span className="tabular-nums" data-meta="alvo">
            {m.alvo}
          </span>{" "}
          {t("Vendas ganhas")}
          {m.atingida ? (
            <> · {t("Meta atingida.")}</>
          ) : (
            <>
              {" · "}
              {t("Faltam")}{" "}
              <span className="tabular-nums" data-meta="falta">
                {m.falta}
              </span>{" "}
              {t("para a meta")}
            </>
          )}
          {m.projecao != null ? (
            <>
              {" · "}
              {t("Projeção para o fim do mês")}:{" "}
              <span className="tabular-nums" data-meta="projecao">
                {m.projecao}
              </span>
            </>
          ) : null}
        </span>
      </div>
      <div className="h-2 min-w-0 flex-1 overflow-hidden rounded-full bg-muted">
        <div
          data-meta="barra"
          className={`h-full rounded-full transition-[width] ${
            m.atingida ? "bg-success" : "bg-primary"
          }`}
          style={{ width: `${Math.min(100, Math.max(0, m.percentual))}%` }}
        />
      </div>
      <span className="shrink-0 text-sm font-semibold tabular-nums" data-meta="percentual">
        {m.percentual}%
      </span>
    </div>
  );

  const linhaDeReceita = (
    m: ProgressoDaReceita | ProgressoDaReceitaDoVendedor,
    marca: Record<string, string>,
    vendedorNome?: string | null,
    chave?: string,
  ) => {
    const moeda = m.moeda ?? MOEDA_PADRAO;
    const projecao = "projecao_cents" in m ? m.projecao_cents : null;
    return (
      <div key={chave} className="flex items-center gap-4" data-rd-metricas="meta-linha" {...marca}>
        <div className="flex min-w-0 shrink-0 flex-col">
          <span className="truncate text-sm font-semibold">
            {t("Meta de receita")}
            {vendedorNome !== undefined ? ` · ${vendedorNome ?? t("Vendedor sem nome")}` : ""}
            {mes ? ` · ${mes}` : ""}
          </span>
          <span className="rd-fs-11 text-muted-foreground">
            <span className="tabular-nums" data-meta-receita="realizado">
              {formatCents(m.realizado_cents, moeda)}
            </span>{" "}
            {t("de")}{" "}
            <span className="tabular-nums" data-meta-receita="alvo">
              {formatCents(m.alvo_cents, moeda)}
            </span>
            {m.atingida ? (
              <> · {t("Meta atingida.")}</>
            ) : (
              <>
                {" · "}
                {t("Faltam")}{" "}
                <span className="tabular-nums" data-meta-receita="falta">
                  {formatCents(m.falta_cents, moeda)}
                </span>{" "}
                {t("para a meta")}
              </>
            )}
            {projecao != null ? (
              <>
                {" · "}
                {t("Projeção para o fim do mês")}:{" "}
                <span className="tabular-nums" data-meta-receita="projecao">
                  {formatCents(projecao, moeda)}
                </span>
              </>
            ) : null}
            {m.parcial ? (
              <>
                {" · "}
                <span data-meta-receita="piso">
                  {t("Leitura parcial: as parcelas somam o que foi lido no período.")}
                </span>
              </>
            ) : null}
          </span>
        </div>
        <div className="h-2 min-w-0 flex-1 overflow-hidden rounded-full bg-muted">
          <div
            data-meta-receita="barra"
            className={`h-full rounded-full transition-[width] ${
              m.atingida ? "bg-success" : "bg-primary"
            }`}
            style={{ width: `${Math.min(100, Math.max(0, m.percentual))}%` }}
          />
        </div>
        <span
          className="shrink-0 text-sm font-semibold tabular-nums"
          data-meta-receita="percentual"
        >
          {m.percentual}%
        </span>
      </div>
    );
  };

  const daEmpresa = metas.filter((m) => m.escopo !== "vendedor");
  const dosVendedores = metas.filter((m) => m.escopo === "vendedor");

  return (
    <Card data-rd-metricas={rd("meta")} data-rd-meta={compacta ? "compacta" : undefined}>
      {compacta ? null : (
        <CardHeader>
          <CardTitle className="text-base">
            {t("Meta do mês")}
            {mes ? ` · ${mes}` : ""}
          </CardTitle>
        </CardHeader>
      )}
      <CardContent className="flex flex-col gap-4">
        {estado === "carregando" ? (
          <div
            className="flex flex-col gap-2"
            aria-busy="true"
            aria-label={t("Carregando a meta do mês")}
          >
            <Skeleton className="h-4 w-48" />
            <Skeleton className="h-2 w-full" />
          </div>
        ) : null}

        {estado === "erro" ? (
          <p className="text-sm text-muted-foreground">
            {t(
              "Não consegui carregar a meta do mês — isto é uma falha de leitura, não a ausência de meta.",
            )}
          </p>
        ) : null}

        {estado === "vazio" ? (
          <div className="flex flex-col gap-2">
            <p className="text-sm text-muted-foreground">
              {t("Nenhuma meta cadastrada para este mês.")}
            </p>
            <p className="text-sm text-muted-foreground">
              {t(
                "Defina a meta em Configurações › Meta de vendas para ver aqui o quanto já foi feito e o quanto falta.",
              )}
            </p>
            {podeConfigurar ? (
              <Link
                href="/app/settings/metas"
                className="text-sm font-medium text-primary underline-offset-4 hover:underline"
              >
                {t("Definir a meta")}
              </Link>
            ) : (
              <p className="text-sm text-muted-foreground">
                {t("Só o administrador e o gerente definem a meta.")}
              </p>
            )}
          </div>
        ) : null}

        {compacta ? (
          <>
            {daEmpresa.map((m) => linhaDeVendas(m))}
            {metaReceita
              ? linhaDeReceita(
                  metaReceita,
                  { "data-meta-receita": "bloco" },
                  undefined,
                  "receita-empresa",
                )
              : null}
            {dosVendedores.length || metasReceitaVendedores.length ? (
              <p
                data-rd-metricas="meta-secao"
                className="text-xs font-semibold tracking-wide text-muted-foreground uppercase"
              >
                {t("Por vendedor")}
              </p>
            ) : null}
            {dosVendedores.map((m) => linhaDeVendas(m))}
            {metasReceitaVendedores.map((m) =>
              linhaDeReceita(
                m,
                { "data-meta-receita-vendedor": m.vendedor_id },
                m.vendedor_nome,
                `receita-${m.id}`,
              ),
            )}
          </>
        ) : null}

        {estado === "ok" && !compacta
          ? metas.map((m) => (
              <div key={m.id} className="flex flex-col gap-2">
                <div className="flex items-center justify-between gap-3">
                  <span className="truncate text-sm" data-meta="dono">
                    {rotulo(m)}
                  </span>
                  <span className="shrink-0 text-sm tabular-nums">
                    <span data-meta="percentual">{m.percentual}%</span> {t("da meta")}
                  </span>
                </div>

                <div className="h-2 w-full overflow-hidden rounded-full bg-muted">
                  <div
                    data-meta="barra"
                    className={`h-full rounded-full transition-[width] ${
                      m.atingida ? "bg-success" : "bg-primary"
                    }`}
                    style={{ width: `${Math.min(100, Math.max(0, m.percentual))}%` }}
                  />
                </div>

                <div className="flex items-center justify-between gap-3 text-sm text-muted-foreground">
                  <span>
                    <span className="tabular-nums" data-meta="realizado">
                      {m.realizado}
                    </span>{" "}
                    {t("de")}{" "}
                    <span className="tabular-nums" data-meta="alvo">
                      {m.alvo}
                    </span>{" "}
                    {t("Vendas ganhas")}
                  </span>
                  <span>
                    {m.atingida ? (
                      t("Meta atingida.")
                    ) : (
                      <>
                        {t("Faltam")}{" "}
                        <span className="tabular-nums" data-meta="falta">
                          {m.falta}
                        </span>{" "}
                        {t("para a meta")}
                      </>
                    )}
                  </span>
                </div>
                {m.projecao != null ? (
                  <p className="text-xs text-muted-foreground">
                    {t("Projeção para o fim do mês")}:{" "}
                    <span className="tabular-nums" data-meta="projecao">
                      {m.projecao}
                    </span>
                  </p>
                ) : null}
              </div>
            ))
          : null}

        {/* Metas de RECEITA por vendedor (migration 1052): a parcela "vendido
            único" dos ganhos de cada um, contra a meta dele. Nos dois visuais. */}
        {estado === "ok" && !compacta
          ? metasReceitaVendedores.map((m) => (
              <div
                key={m.id}
                className="flex flex-col gap-2"
                data-meta-receita-vendedor={m.vendedor_id}
              >
                <div className="flex items-center justify-between gap-3">
                  <span className="truncate text-sm">
                    {t("Meta de receita")} · {m.vendedor_nome ?? t("Vendedor sem nome")}
                  </span>
                  <span className="shrink-0 text-sm tabular-nums">
                    <span data-meta-receita="percentual">{m.percentual}%</span> {t("da meta")}
                  </span>
                </div>
                <div className="h-2 w-full overflow-hidden rounded-full bg-muted">
                  <div
                    data-meta-receita="barra"
                    className={`h-full rounded-full transition-[width] ${
                      m.atingida ? "bg-success" : "bg-primary"
                    }`}
                    style={{ width: `${Math.min(100, Math.max(0, m.percentual))}%` }}
                  />
                </div>
                <div className="flex items-center justify-between gap-3 text-sm text-muted-foreground">
                  <span>
                    <span className="tabular-nums" data-meta-receita="realizado">
                      {formatCents(m.realizado_cents, m.moeda ?? MOEDA_PADRAO)}
                    </span>{" "}
                    {t("de")}{" "}
                    <span className="tabular-nums" data-meta-receita="alvo">
                      {formatCents(m.alvo_cents, m.moeda ?? MOEDA_PADRAO)}
                    </span>
                  </span>
                  <span>
                    {m.atingida ? (
                      t("Meta atingida.")
                    ) : (
                      <>
                        {t("Faltam")}{" "}
                        <span className="tabular-nums" data-meta-receita="falta">
                          {formatCents(m.falta_cents, m.moeda ?? MOEDA_PADRAO)}
                        </span>{" "}
                        {t("para a meta")}
                      </>
                    )}
                  </span>
                </div>
                {m.projecao_cents != null ? (
                  <p className="text-xs text-muted-foreground">
                    {t("Projeção para o fim do mês")}:{" "}
                    <span className="tabular-nums" data-meta-receita="projecao">
                      {formatCents(m.projecao_cents, m.moeda ?? MOEDA_PADRAO)}
                    </span>
                  </p>
                ) : null}
              </div>
            ))
          : null}

        {/* Meta de RECEITA em R$ (migration 1029): ganho no mês / meta. Só aparece
            com meta cadastrada — sem ela não há barra (e não é "0%") — e só no
            NOVO VISUAL (o redesign), como os demais extras do v49. */}
        {metaReceita && rd("meta") && !compacta ? (
          <div className="flex flex-col gap-2" data-meta-receita="bloco">
            <div className="flex items-center justify-between gap-3">
              <span className="truncate text-sm">{t("Meta de receita")}</span>
              <span className="shrink-0 text-sm tabular-nums">
                <span data-meta-receita="percentual">{metaReceita.percentual}%</span> {t("da meta")}
              </span>
            </div>
            <div className="h-2 w-full overflow-hidden rounded-full bg-muted">
              <div
                data-meta-receita="barra"
                className={`h-full rounded-full transition-[width] ${
                  metaReceita.atingida ? "bg-success" : "bg-primary"
                }`}
                style={{ width: `${Math.min(100, Math.max(0, metaReceita.percentual))}%` }}
              />
            </div>
            <div className="flex items-center justify-between gap-3 text-sm text-muted-foreground">
              <span>
                <span className="tabular-nums" data-meta-receita="realizado">
                  {formatCents(metaReceita.realizado_cents, metaReceita.moeda ?? MOEDA_PADRAO)}
                </span>{" "}
                {t("de")}{" "}
                <span className="tabular-nums" data-meta-receita="alvo">
                  {formatCents(metaReceita.alvo_cents, metaReceita.moeda ?? MOEDA_PADRAO)}
                </span>
              </span>
              <span>
                {metaReceita.atingida ? (
                  t("Meta atingida.")
                ) : (
                  <>
                    {t("Faltam")}{" "}
                    <span className="tabular-nums" data-meta-receita="falta">
                      {formatCents(metaReceita.falta_cents, metaReceita.moeda ?? MOEDA_PADRAO)}
                    </span>{" "}
                    {t("para a meta")}
                  </>
                )}
              </span>
            </div>
            {metaReceita.parcial ? (
              <p className="text-xs text-muted-foreground" data-meta-receita="piso">
                {t("Leitura parcial: as parcelas somam o que foi lido no período.")}
              </p>
            ) : null}
          </div>
        ) : null}

        {/* As DUAS parcelas do período (fatia 2, item 1, da #3602). Só aparecem
            quando há recorrência preenchida: quem nunca usa o campo continua
            vendo exatamente o painel de antes. Cada moeda na sua linha — somar
            dólar com real produziria um número que não existe (Régua 3). */}
        {valores && valores.negocios_com_recorrencia > 0 ? (
          <div className="flex flex-col gap-2 border-t pt-3" data-valores="periodo">
            {valores.por_moeda.map((balde) => (
              <div
                key={balde.moeda ?? "sem-moeda"}
                className="flex flex-col gap-1 text-sm"
                data-valores="moeda"
              >
                <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
                  <span>
                    <span className="text-muted-foreground">{t("Vendido único")}: </span>
                    <span className="tabular-nums" data-valores="unico">
                      {formatValorDoNegocio(balde.unico_centavos, balde.moeda ?? MOEDA_PADRAO)}
                    </span>
                  </span>
                  <span>
                    <span className="text-muted-foreground">
                      {t("Recorrência nova (mensal)")}:{" "}
                    </span>
                    <span className="tabular-nums" data-valores="recorrente-mensal">
                      {formatValorDoNegocio(
                        balde.recorrente_mensal_centavos,
                        balde.moeda ?? MOEDA_PADRAO,
                      )}
                    </span>
                    <span className="text-muted-foreground">{t("/mês")}</span>
                  </span>
                </div>
                <span className="text-xs text-muted-foreground" data-valores="com-recorrencia">
                  {balde.negocios_com_recorrencia}{" "}
                  {balde.negocios_com_recorrencia === 1
                    ? t("negócio com recorrência")
                    : t("negócios com recorrência")}
                </span>
              </div>
            ))}
            {valores.truncado ? (
              <p className="text-xs text-muted-foreground" data-valores="piso">
                {t("Leitura parcial: as parcelas somam o que foi lido no período.")}
              </p>
            ) : null}
          </div>
        ) : null}
      </CardContent>
    </Card>
  );
}
