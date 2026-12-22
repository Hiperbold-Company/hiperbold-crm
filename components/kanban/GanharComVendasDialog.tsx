"use client";

import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { useT } from "@/hooks/i18n/useT";
import { formatValorDoNegocio, MOEDA_PADRAO } from "@/lib/money";
import { useMarcaDoPipeline } from "@/lib/redesign/pipeline";
import type { Lead } from "@/lib/types/leads";

/**
 * O Ganho deste negócio precisa de aviso? Só quando ele tem vendas registradas e a soma delas não é o valor
 * que ele tinha antes: o que conta é a soma, e quem marca o Ganho precisa ver a diferença.
 */
export function ganhoDiverge(
  lead: Pick<Lead, "status" | "value_cents" | "valor_pelas_vendas" | "valor_digitado_cents">,
): boolean {
  return (
    lead.status !== "won" &&
    lead.valor_pelas_vendas === true &&
    lead.valor_digitado_cents != null &&
    lead.valor_digitado_cents !== lead.value_cents
  );
}

/** A confirmação do Ganho quando as vendas registradas e o valor do negócio são números diferentes. */
export function GanharComVendasDialog({
  lead,
  onOpenChange,
  onConfirm,
}: {
  /** `null` fecha. */
  lead: Lead | null;
  onOpenChange: (aberto: boolean) => void;
  onConfirm: () => void;
}) {
  const t = useT();
  const rd = useMarcaDoPipeline();
  const valor = (cents: number | null | undefined) =>
    formatValorDoNegocio(cents ?? 0, lead?.currency ?? MOEDA_PADRAO);
  return (
    <AlertDialog open={lead !== null} onOpenChange={onOpenChange}>
      <AlertDialogContent
        onClick={(e) => e.stopPropagation()}
        data-testid="ganhar-com-vendas"
        data-rd-pipeline={rd("ganhar-com-vendas")}
      >
        <AlertDialogHeader>
          <AlertDialogTitle>{t("Marcar como ganho")}</AlertDialogTitle>
          <AlertDialogDescription>
            <span className="block font-medium tabular-nums text-text" data-testid="ganhar-com-vendas-valores">
              {t("Vendas registradas")}: {valor(lead?.value_cents)}; {t("valor do negócio era")}{" "}
              {valor(lead?.valor_digitado_cents)}
            </span>
            <span className="mt-1 block">
              {t("Na meta e nos relatórios contam as vendas registradas. Se faltou alguma, registre antes.")}
            </span>
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel className="max-md:min-h-11">{t("Cancelar")}</AlertDialogCancel>
          <AlertDialogAction className="max-md:min-h-11" onClick={onConfirm}>
            {t("Marcar como ganho")}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
