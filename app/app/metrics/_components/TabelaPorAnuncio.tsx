"use client";

/**
 * A dimensão ANÚNCIO da aba Origens: tabela no computador, cartões no celular.
 * A ordem (valor ganho, depois negócios, "(sem anúncio)" no fim) vem do banco.
 */
import Link from "next/link";
import type { ReactNode } from "react";

import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { usePermissionSeHouverSessao } from "@/hooks/auth/AuthProvider";
import { useT } from "@/hooks/i18n/useT";
import type { LinhaDeAnuncio } from "@/hooks/metrics/useDesempenho";
import { formatarPercentual } from "@/lib/metrics/formatar-percentual";
import { useMarcaDasMetricas } from "@/lib/redesign/metricas";
import { cn } from "@/lib/utils";

/** O nome; sem nome, o id que se conhece; sem anúncio, o rótulo próprio. */
export function rotuloDoAnuncio(l: LinhaDeAnuncio, t: (s: string) => string): string {
  return l.nome ?? l.anuncio_id ?? l.chave ?? t("(sem anúncio)");
}

export function TabelaPorAnuncio({
  linhas,
  valor,
  tag,
  children,
}: {
  linhas: LinhaDeAnuncio[];
  valor: (cents: number) => string;
  tag: string;
  /** O gráfico de barras, ao lado da tabela. */
  children: ReactNode;
}) {
  const t = useT();
  const rd = useMarcaDasMetricas();
  // Conversões é tela de administrador (`app/app/settings/conversoes/page.tsx`): para os
  // outros o link levaria a "sem acesso".
  const veConversoes = usePermissionSeHouverSessao("settings.write");

  if (!linhas.some((l) => l.chave !== null)) {
    return (
      <div className="flex flex-col gap-1" data-testid="anuncios-vazio" data-rd-metricas={rd("vazio")}>
        <p className="text-sm">{t("Nenhum negócio veio de anúncio neste período.")}</p>
        <p className="text-xs text-muted-foreground">
          {t(
            "Os negócios só ganham o anúncio quando o contato chega por um link ou formulário de anúncio do Meta ou do Google.",
          )}
        </p>
        {veConversoes ? (
          <Link
            href="/app/settings/conversoes"
            className="inline-flex items-center self-start text-xs text-accent hover:underline max-md:min-h-11"
          >
            {t("Ver Conversões")}
          </Link>
        ) : null}
      </div>
    );
  }

  const taxa = (l: LinhaDeAnuncio) => (l.total > 0 ? formatarPercentual(l.taxa_de_ganho * 100, tag) : "—");

  return (
    <div className="grid gap-6 lg:grid-cols-2">
      {children}
      <div className="overflow-x-auto max-md:hidden" data-testid="desempenho-tabela-anuncios" data-rd-metricas={rd("tabela")}>
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>{t("Anúncio")}</TableHead>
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
                <TableCell className={cn("max-w-48", l.chave === null && "text-muted-foreground")}>
                  <span className="block truncate" title={rotuloDoAnuncio(l, t)}>
                    {rotuloDoAnuncio(l, t)}
                  </span>
                  {l.campanha ? (
                    <span
                      className="block truncate text-xs text-muted-foreground"
                      title={l.campanha}
                      data-rd-metricas={rd("tabela-sub")}
                    >
                      {l.campanha}
                    </span>
                  ) : null}
                </TableCell>
                <TableCell className="text-right tabular-nums">{l.total}</TableCell>
                <TableCell className="text-right tabular-nums">{l.ganhos}</TableCell>
                <TableCell className="text-right tabular-nums">{l.perdidos}</TableCell>
                <TableCell className="text-right tabular-nums">{taxa(l)}</TableCell>
                <TableCell className="text-right tabular-nums">{valor(l.valor_ganho_cents)}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>

      <ul className="flex flex-col gap-2 md:hidden" data-testid="anuncios-cartoes">
        {linhas.map((l) => (
          <li key={l.chave ?? "__sem__"} className="rounded-lg border p-3">
            <p className={cn("line-clamp-2 text-sm font-medium", l.chave === null && "text-muted-foreground")}>
              {rotuloDoAnuncio(l, t)}
            </p>
            {l.campanha ? <p className="truncate text-xs text-muted-foreground">{l.campanha}</p> : null}
            <dl className="mt-2 grid grid-cols-2 gap-2 text-sm">
              {[
                [t("Negócios"), l.total],
                [t("Ganhos"), l.ganhos],
                [t("Taxa de ganho"), taxa(l)],
                [t("Valor ganho"), valor(l.valor_ganho_cents)],
              ].map(([nome, numero]) => (
                <div key={nome}>
                  <dt className="text-xs text-muted-foreground">{nome}</dt>
                  <dd className="tabular-nums">{numero}</dd>
                </div>
              ))}
            </dl>
          </li>
        ))}
      </ul>
    </div>
  );
}
