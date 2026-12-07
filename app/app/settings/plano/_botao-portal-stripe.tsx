"use client";

/**
 * "Gerenciar pagamento" da assinatura pela Stripe (empresa dos EUA, D-253):
 * abre o Billing Portal da Stripe (trocar cartão, cancelar) na mesma aba. A
 * volta é a ponte `/voltar-do-pagamento?para=plano`. Erro: a `message` do
 * `{ error }` padrão da rota.
 */
import { useState } from "react";

import { Button } from "@/components/ui/button";
import { useT } from "@/hooks/i18n/useT";
import { apiClient } from "@/lib/api/client";
import { ApiError } from "@/lib/api/types";
import { ArrowSquareOut, CircleNotch } from "@/lib/ui/icons";

export function BotaoPortalStripe() {
  const t = useT();
  const [abrindo, setAbrindo] = useState(false);
  const [erro, setErro] = useState<string | null>(null);

  async function abrir() {
    setAbrindo(true);
    setErro(null);
    try {
      const r = await apiClient.post<{ data: { url: string } }>("/api/v1/billing/stripe/portal", {});
      window.location.assign(r.data.url);
    } catch (err) {
      setErro(
        err instanceof ApiError && err.message && err.message !== err.code
          ? err.message
          : t("Não conseguimos abrir o portal de pagamento. Tente de novo em instantes."),
      );
      setAbrindo(false);
    }
  }

  return (
    <div className="space-y-2">
      <Button variant="outline" size="sm" disabled={abrindo} onClick={() => void abrir()}>
        {abrindo ? <CircleNotch className="size-4 animate-spin" aria-hidden /> : <ArrowSquareOut className="size-4" aria-hidden />}
        {abrindo ? t("Abrindo…") : t("Gerenciar pagamento")}
      </Button>
      {erro && (
        <p role="alert" className="text-sm text-destructive">
          {erro}
        </p>
      )}
    </div>
  );
}
