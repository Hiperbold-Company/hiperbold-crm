"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { toast } from "sonner";

import { escolherPaisDoOnboarding } from "@/app/actions/onboarding/escolherPais";
import { SeletorDePais } from "@/app/onboarding/_components/SeletorDePais";
import { useT } from "@/hooks/i18n/useT";
import { MENSAGEM_CHECKOUT_STRIPE_ABERTO, MENSAGEM_PAIS_COM_ASSINATURA_VIVA } from "@/lib/billing/stripe/provedor";

/**
 * O país no passo de pagamento, antes da escolha do plano. Trocar grava país e
 * moeda (`escolherPaisDoOnboarding`) e recarrega a página, que monta os planos
 * no provedor certo: Stripe, em dólar, para os Estados Unidos; Asaas, em real,
 * para o resto. Recusa (assinatura viva, cobrança em aberto) volta o campo ao
 * país anterior.
 */
export function PaisDoPassoPlano({ paisInicial, orgId }: { paisInicial: string; orgId: string }) {
  const t = useT();
  const router = useRouter();
  const [pais, setPais] = useState(paisInicial);
  const [salvando, iniciar] = useTransition();

  function trocar(novo: string) {
    const anterior = pais;
    setPais(novo);
    iniciar(async () => {
      const r = await escolherPaisDoOnboarding({ country: novo, organization_id: orgId });
      if (!r.ok) {
        setPais(anterior);
        toast.error(
          r.error === "pais_com_assinatura_viva"
            ? t(MENSAGEM_PAIS_COM_ASSINATURA_VIVA)
            : r.error === "pais_com_checkout_stripe_aberto"
              ? t(MENSAGEM_CHECKOUT_STRIPE_ABERTO)
              : t("Não foi possível salvar o país agora. Tente novamente."),
        );
        return;
      }
      if (r.trocou) router.refresh();
    });
  }

  return (
    <div className="max-w-sm" data-testid="plano-pais">
      <SeletorDePais valor={pais} aoMudar={trocar} desabilitado={salvando} />
    </div>
  );
}
