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
import { useActiveOrg } from "@/hooks/auth/AuthProvider";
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

/** Quantos negócios do lote a janela nomeia; os demais viram contagem. */
const NOMEADOS = 5;

/**
 * "Registrar venda" é opcional por empresa: desligada, a janela não convida a registrar. Componente à parte
 * para a sessão só ser lida com a janela aberta: ela fica montada, fechada, no quadro inteiro.
 */
function OQueContaNaMeta() {
  const t = useT();
  return useActiveOrg()?.registrar_venda === true
    ? t("Na meta e nos relatórios contam as vendas registradas. Se faltou alguma, registre antes.")
    : t("Na meta e nos relatórios contam as vendas registradas.");
}

/**
 * A confirmação do Ganho quando as vendas registradas e o valor do negócio são números diferentes. No lote,
 * uma linha por negócio que diverge, com o nome dele.
 */
export function GanharComVendasDialog({
  leads,
  emLote = false,
  onOpenChange,
  onConfirm,
}: {
  /** Os que divergem. Vazio fecha. */
  leads: readonly Lead[];
  emLote?: boolean;
  onOpenChange: (aberto: boolean) => void;
  onConfirm: () => void;
}) {
  const t = useT();
  const rd = useMarcaDoPipeline();
  const valor = (lead: Lead, cents: number | null | undefined) =>
    formatValorDoNegocio(cents ?? 0, lead.currency ?? MOEDA_PADRAO);
  return (
    <AlertDialog open={leads.length > 0} onOpenChange={onOpenChange}>
      <AlertDialogContent
        onClick={(e) => e.stopPropagation()}
        data-testid="ganhar-com-vendas"
        data-rd-pipeline={rd("ganhar-com-vendas")}
      >
        <AlertDialogHeader>
          <AlertDialogTitle>{t("Marcar como ganho")}</AlertDialogTitle>
          <AlertDialogDescription>
            {leads.slice(0, NOMEADOS).map((lead) => (
              <span
                key={lead.id}
                className="block font-medium tabular-nums text-text"
                data-testid="ganhar-com-vendas-valores"
              >
                {emLote ? `${lead.title} · ` : null}
                {t("Vendas registradas")}: {valor(lead, lead.value_cents)}; {t("valor do negócio era")}{" "}
                {valor(lead, lead.valor_digitado_cents)}
              </span>
            ))}
            {leads.length > NOMEADOS && (
              <span className="block">
                {t("e mais {n} na mesma situação").replace("{n}", String(leads.length - NOMEADOS))}
              </span>
            )}
            <span className="mt-1 block">
              <OQueContaNaMeta />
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
