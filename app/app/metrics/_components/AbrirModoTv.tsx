"use client";

/** A porta do modo TV, no cabeçalho do Desempenho. A tela cheia do navegador é pedida pela própria TV. */
import Link from "next/link";

import { useT } from "@/hooks/i18n/useT";
import { Button } from "@/components/ui/button";
import { CAMINHO_DO_MODO_TV } from "@/lib/metrics/modo-tv";
import { MonitorPlay } from "@/lib/ui/icons";

export function AbrirModoTv({ className }: { className?: string }) {
  const t = useT();
  return (
    <Button asChild variant="outline" className={className}>
      <Link href={CAMINHO_DO_MODO_TV} data-testid="abrir-modo-tv">
        <MonitorPlay aria-hidden />
        {t("Modo TV")}
      </Link>
    </Button>
  );
}
