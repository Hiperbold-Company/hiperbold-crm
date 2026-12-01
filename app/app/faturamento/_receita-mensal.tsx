"use client";

/**
 * Receita ganha por mês (últimos 12) com a linha da meta de cada mês.
 *
 * Só apresenta: a série vem pronta de `fn_receita_ganha_mensal` (via
 * `/api/v1/reports/financeiro/receita-mensal`) e este componente não soma nada.
 * Receita ganha = valor dos NEGÓCIOS ganhos no mês (a régua de Métricas) — não é
 * o "Faturado" das comandas, que é outro número e continua nos cartões. A linha da
 * meta só existe se algum mês tem meta; sem meta, só as barras.
 */
import {
  Bar,
  CartesianGrid,
  ComposedChart,
  Line,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";

import { useT } from "@/hooks/i18n/useT";
import { useTagDeIdioma } from "@/hooks/i18n/useLocaleDeData";
import type { MesDaReceita } from "@/lib/metas/receita";
import { formatCents } from "@/lib/money";

export interface SerieDaReceita {
  moeda: string;
  meses: MesDaReceita[];
  tem_meta: boolean;
}

function mesCurto(mes: string, tag: string): string {
  return new Date(`${mes}T00:00:00Z`).toLocaleDateString(tag, {
    month: "short",
    year: "2-digit",
    timeZone: "UTC",
  });
}

export function ReceitaMensal({ serie }: { serie: SerieDaReceita }) {
  const t = useT();
  const tag = useTagDeIdioma();
  // Série que não veio (resposta sem `meses`): estado vazio, nunca a tela quebrada.
  const meses = Array.isArray(serie?.meses) ? serie.meses : [];
  const dados = meses.map((m) => ({
    mes: m.mes,
    receita: m.receita_cents,
    // Sem meta no mês, o ponto some (nulo): a linha não despenca a zero.
    meta: m.meta_cents,
  }));
  const dinheiro = (cents: number) => formatCents(cents, serie?.moeda ?? "BRL");

  return (
    <section
      className="flex flex-col gap-2 rounded-lg border border-border bg-surface p-4"
      data-testid="receita-mensal"
      data-rd-faturamento="receita-mensal"
    >
      <div>
        <h2 className="text-base font-semibold">{t("Receita ganha por mês")}</h2>
        <p className="text-xs text-text-muted">
          {t("Valor dos negócios ganhos em cada mês, nos últimos 12 meses.")}
        </p>
      </div>
      {meses.length === 0 ? (
        <p className="py-8 text-center text-sm text-text-muted" data-testid="receita-mensal-vazia">
          —
        </p>
      ) : null}
      <div style={{ height: 240 }} className={meses.length === 0 ? "hidden" : "w-full"}>
        <ResponsiveContainer width="100%" height="100%">
          <ComposedChart data={dados} margin={{ top: 8, right: 8, left: 0, bottom: 0 }}>
            <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="var(--color-border)" />
            <XAxis
              dataKey="mes"
              tickFormatter={(m: string) => mesCurto(m, tag)}
              tick={{ fontSize: 11, fill: "var(--color-text-muted)" }}
              minTickGap={8}
            />
            <YAxis
              tick={{ fontSize: 11, fill: "var(--color-text-muted)" }}
              tickFormatter={(n: number) => dinheiro(n)}
              width={88}
              allowDecimals={false}
            />
            <Tooltip
              contentStyle={{
                border: "1px solid var(--color-border)",
                background: "var(--color-surface)",
                color: "var(--color-text)",
                borderRadius: 8,
                fontSize: 12,
              }}
              labelFormatter={(m) => mesCurto(String(m), tag)}
              formatter={(v, nome) => [dinheiro(Number(v)), String(nome)]}
              cursor={{ fill: "var(--color-surface-elevated)" }}
            />
            <Bar
              dataKey="receita"
              name={t("Receita ganha")}
              fill="var(--color-accent)"
              radius={[4, 4, 0, 0]}
              isAnimationActive={false}
            />
            {serie?.tem_meta ? (
              <Line
                dataKey="meta"
                name={t("Meta")}
                type="monotone"
                stroke="var(--color-warning)"
                strokeWidth={2}
                dot={{ r: 3 }}
                connectNulls={false}
                isAnimationActive={false}
              />
            ) : null}
          </ComposedChart>
        </ResponsiveContainer>
      </div>
    </section>
  );
}
