"use client";

import { Card } from "@/components/ui/card";
import { useT } from "@/hooks/i18n/useT";
import type { UsoNoMes } from "@/lib/ai/decisao/uso-no-mes";

/**
 * "Uso por tipo": quantas decisões cada tipo de tarefa do Jev teve no mês corrente.
 * Tipo que esta versão não conhece aparece com o nome cru; dado ausente (imagem anterior)
 * não desenha nada.
 */
export function UsoPorTipo({ uso }: { uso: UsoNoMes | undefined }) {
  const t = useT();
  if (!uso) return null;

  return (
    // Card como o CartaoDoJev logo abaixo: a section crua ficava com o fundo da página.
    <Card
      role="region"
      aria-labelledby="jev-uso-por-tipo"
      data-testid="jev-uso-por-tipo"
      className="mb-5 p-4"
    >
      <h2 id="jev-uso-por-tipo" className="m-0 text-base font-semibold">
        {t("Uso por tipo")}
      </h2>
      <p className="mt-1 text-xs opacity-70">{t("Decisões do Jev no mês corrente, por tipo.")}</p>
      {uso.tipos.length === 0 ? (
        <p className="mt-3 text-sm" data-testid="jev-uso-vazio">
          {t("Nenhuma decisão do Jev neste mês ainda.")}
        </p>
      ) : (
        <ul className="m-0 mt-3 list-none space-y-1.5 p-0">
          {uso.tipos.map((tipo) => (
            <li key={tipo.tarefa} className="flex items-baseline justify-between gap-3 text-sm" data-testid="jev-uso-linha">
              <span>{tipo.rotulo ? t(tipo.rotulo) : tipo.tarefa}</span>
              <span className="tabular-nums">
                {tipo.decisoes}
                {tipo.comparadas > 0 ? (
                  <span className="ml-2 text-xs opacity-70">
                    {Math.round((tipo.concordaram / tipo.comparadas) * 100)}% {t("de concordância")}
                  </span>
                ) : null}
              </span>
            </li>
          ))}
        </ul>
      )}
      {uso.mais_tipos ? <p className="mt-2 text-xs opacity-70">{t("Há outros tipos que não cabem na lista.")}</p> : null}
    </Card>
  );
}
