"use client";

import Link from "next/link";

import { BotaoFecharAviso, useAvisoFechavel } from "@/components/ui/aviso-fechavel";
import { useT } from "@/hooks/i18n/useT";
import { fraseDaFaixa } from "@/lib/cobranca/faixa";

/**
 * A faixa de teste grátis em `/app` (spec da cobrança §9): só para o admin da
 * empresa, só com a cobrança ligada, nos últimos 7 dias. É porta, não trava:
 * leva ao painel do plano.
 */
export function FaixaDoTesteGratis({ dias, orgId = "" }: { dias: number; orgId?: string }) {
  const t = useT();
  const { fechado, fechar } = useAvisoFechavel(`teste-gratis:${orgId}`, String(dias));
  if (fechado) return null;
  return (
    <div
      role="status"
      className="relative flex flex-wrap items-center justify-center gap-2 border-b border-info/30 bg-info-bg px-12 py-2 text-sm text-info-fg"
    >
      <span>{t(fraseDaFaixa(dias)).replace("{n}", String(dias))}</span>
      <Link href="/app/settings/billing" className="font-medium underline">
        {t("Ver o plano")}
      </Link>
      <BotaoFecharAviso aoFechar={fechar} className="absolute top-1/2 right-3 -translate-y-1/2" />
    </div>
  );
}
