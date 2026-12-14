"use client";

/**
 * As abas de "Execuções de IA" (oficial #5857).
 *
 * Eram duas listas escritas à mão, uma na tela de execuções e outra no
 * roteamento — e a terceira aba (o traço do turno, #3201) teria de ser
 * acrescentada nas duas, com o risco de uma delas esquecer. Aqui a lista é uma
 * só; quem some é o link da aba em que se está.
 *
 * Com o redesign ligado, as abas viram o controle segmentado do v2:
 * `data-rd-automacoes="abas"` no contêiner e `"aba"` em cada item (o CSS mora
 * no bloco "redesign: automacoes" de `app/globals.css`). Desligado, `rd()`
 * devolve `undefined` e o DOM sai como o do oficial.
 */
import Link from "next/link";

import { useT } from "@/hooks/i18n/useT";
import { useMarcaDasAutomacoes } from "@/lib/redesign/automacoes";

const ABAS = [
  { href: "/app/ai/runs", rotulo: "Execuções" },
  { href: "/app/ai/runs?tab=roteamento", rotulo: "Roteamento" },
  { href: "/app/ai/runs?tab=traco", rotulo: "Traço do turno" },
] as const;

export type AbaDasExecucoes = (typeof ABAS)[number]["rotulo"];

export function AbasDasExecucoes({
  atual,
  className = "mt-2 flex flex-wrap gap-3 text-sm",
}: {
  atual: AbaDasExecucoes;
  className?: string;
}) {
  const t = useT();
  const rd = useMarcaDasAutomacoes();
  return (
    <div className={className} data-rd-automacoes={rd("abas")}>
      {ABAS.map((aba) =>
        aba.rotulo === atual ? (
          <span key={aba.href} aria-current="page" className="font-medium" data-rd-automacoes={rd("aba")}>
            {t(aba.rotulo)}
          </span>
        ) : (
          <Link key={aba.href} href={aba.href} className="underline" data-rd-automacoes={rd("aba")}>
            {t(aba.rotulo)}
          </Link>
        ),
      )}
    </div>
  );
}
