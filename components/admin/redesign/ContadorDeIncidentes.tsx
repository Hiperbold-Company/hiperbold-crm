"use client";
/**
 * Contador de incidentes abertos no item "Incidentes" do menu da Plataforma
 * (redesign). Só é montado com o redesign ligado, então o menu de antes não faz
 * a consulta. Some quando não há incidente aberto ou enquanto a contagem não chegou.
 */
import { useT } from "@/hooks/i18n/useT";
import { useAdminDashboardResumo } from "@/hooks/useAdminDashboardResumo";

export function ContadorDeIncidentes() {
  const t = useT();
  const { data } = useAdminDashboardResumo();
  const abertos = data?.incidentes_abertos ?? 0;
  if (abertos <= 0) return null;
  return (
    <span
      data-rd-plataforma="menu-contador"
      aria-label={`${abertos} ${t("incidentes abertos")}`}
      className="ml-auto inline-flex min-w-5 items-center justify-center rounded-full bg-error-bg px-1.5 text-xs font-semibold tabular-nums text-error-fg"
    >
      {abertos > 99 ? "99+" : abertos}
    </span>
  );
}
