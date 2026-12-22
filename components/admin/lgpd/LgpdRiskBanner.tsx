"use client";
import Link from "next/link";
import { Warning } from "@/lib/ui/icons";
import type { AdminLgpdRequest } from "@/hooks/useAdminLGPDRequests";
import { BotaoFecharAviso, useAvisoFechavel } from "@/components/ui/aviso-fechavel";
import { useT } from "@/hooks/i18n/useT";
import { STATUS_ENCERRADOS_SET } from "@/lib/lgpd/status-encerrados";

interface LgpdRiskBannerProps {
  requests: AdminLgpdRequest[];
}

export function LgpdRiskBanner({ requests }: LgpdRiskBannerProps) {
  const t = useT();
  const active = requests.filter((r) => !STATUS_ENCERRADOS_SET.has(r.status));
  const critical = active.filter(
    (r) => r.risk_level === "expired" || r.risk_level === "at_risk",
  );

  // Pedido novo em risco, ou um que venceu, muda a versão: a faixa volta.
  const versao = critical
    .map((r) => `${r.id}:${r.risk_level}`)
    .sort()
    .join(",");
  const { fechado, fechar } = useAvisoFechavel("lgpd-em-risco", versao);

  if (critical.length === 0 || fechado) return null;

  const count = critical.length;

  return (
    <div
      role="alert"
      className="sticky top-0 z-10 flex items-center justify-between gap-4 rounded-lg border border-error/30 bg-surface bg-linear-to-b from-error-bg to-error-bg px-4 py-3 text-sm text-error-fg"
    >
      <div className="flex items-center gap-3">
        <Warning
          size={18}
          weight="fill"
          className="shrink-0 text-error-fg"
          aria-hidden
        />
        <span>
          <strong>{count}</strong>{" "}
          {count === 1
            ? t("solicitação vencendo em menos de 24h ou já vencida")
            : t("solicitações vencendo em menos de 24h ou já vencidas")}
          {" — "}
          {t("ação imediata requerida.")}
        </span>
      </div>
      <div className="flex shrink-0 items-center gap-2">
        <Link
          href="/admin/lgpd?risk_level=expired"
          className="shrink-0 text-xs font-medium underline underline-offset-2 hover:opacity-80"
        >
          {t("Ver detalhes")}
        </Link>
        <BotaoFecharAviso aoFechar={fechar} />
      </div>
    </div>
  );
}
