"use client";

import type { ReactNode } from "react";

import { useT } from "@/hooks/i18n/useT";
import { useMarcaDeEntrar } from "@/lib/redesign/entrar";
import { Lightning } from "@/lib/ui/icons";

/** O convite das respostas rápidas prontas: na tela final do primeiro acesso e em Respostas rápidas vazia. */
export function ConviteDeRespostas({ acao }: { acao: ReactNode }) {
  const t = useT();
  const rd = useMarcaDeEntrar();
  return (
    <section
      data-testid="convite-de-respostas"
      data-rd-entrar={rd("final-convite")}
      className="flex items-start gap-3 rounded-lg border border-dashed border-border p-4 max-md:flex-col"
    >
      <Lightning size={20} className="shrink-0 text-accent" aria-hidden />
      <div className="min-w-0 flex-1">
        <h3 className="text-sm font-medium">{t("Respostas prontas para o seu WhatsApp")}</h3>
        <p className="text-xs text-muted-foreground">
          {t("Separamos algumas respostas rápidas para o seu tipo de negócio. Você revisa e escolhe quais ficam.")}
        </p>
      </div>
      {acao}
    </section>
  );
}
