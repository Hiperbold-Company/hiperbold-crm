"use client";
import { useT } from "@/hooks/i18n/useT";
import { useEffect, useState } from "react";
import { flushSync } from "react-dom";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { AVISO, useOrganizationTransition } from "@/components/shell/OrganizationTransitionProvider";

export interface ImpersonatingInfo {
  tenantId: string;
  tenantName: string;
  expiresAt: string;
  accessMode?: "full" | "support_readonly";
}
export function notifySupportTransition() {
  const carimbo = String(Date.now());
  localStorage.setItem(AVISO, carimbo);
  // Por aba: o documento que esta aba abre em seguida reconhece o próprio aviso.
  sessionStorage.setItem(AVISO, carimbo);
}
export function ImpersonateBanner({ impersonating, ended = false }: {
  impersonating: ImpersonatingInfo | null; ended?: boolean;
}) {
  const t = useT();
  const [busy, setBusy] = useState(false);
  const transition = useOrganizationTransition();
  useEffect(() => {
    if (!impersonating || ended) return;
    const timer = setTimeout(() => {
      transition.begin(t("Acompanhamento encerrado. Confirmando acesso…"));
      window.location.assign("/support-ended");
    }, Math.max(0, new Date(impersonating.expiresAt).getTime()-Date.now()));
    return () => clearTimeout(timer);
  }, [impersonating, ended, transition, t]);
  if (!impersonating) return null;
  async function handleEnd() {
    flushSync(() => { setBusy(true); transition.begin(t("Encerrando acompanhamento…")); });
    try {
      const res = await fetch("/api/v1/admin/impersonate/end", { method: "POST" });
      if (!res.ok) throw new Error(t("Não foi possível encerrar o acompanhamento. Tente novamente."));
      notifySupportTransition();
      window.location.assign("/app/inbox");
    } catch (error) {
      transition.cancel(); setBusy(false);
      toast.error(error instanceof Error ? error.message : t("Falha de conexão."));
    }
  }
  return <div role="alert" className="sticky top-0 z-50 flex items-center justify-between gap-4 border-b border-warning/30 bg-surface bg-linear-to-b from-warning-bg to-warning-bg px-4 py-2 text-sm text-warning-fg">
    <span>{ended ? t("Acompanhamento encerrado") : t("Suporte à organização")} <strong>{impersonating.tenantName}</strong>
      {!ended && (impersonating.accessMode === "support_readonly" ? ` — ${t("Somente leitura")}` : ` — ${t("Edição permitida")}`)}</span>
    <Button size="sm" variant="outline" onClick={handleEnd} disabled={busy}>{t("Sair do acompanhamento")}</Button>
  </div>;
}
