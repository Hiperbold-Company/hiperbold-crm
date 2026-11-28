import { Badge } from "@/components/ui/badge";
import { useT } from "@/hooks/i18n/useT";
import { useMarcaDasAutomacoes } from "@/lib/redesign/automacoes";
import type { FollowupFlowStatus } from "@/hooks/followup/useFollowupFlows";

const LABEL: Record<FollowupFlowStatus, string> = {
  draft: "Rascunho",
  active: "Ativo",
  disabled: "Desativado",
};

// Literal por ramo: chave montada em runtime não chega ao dicionário.
function rotuloDoRedesign(t: (chave: string) => string, status: FollowupFlowStatus): string {
  if (status === "active") return t("Ligado");
  if (status === "disabled") return t("Desligado");
  return t("Rascunho");
}

const VARIANT: Record<FollowupFlowStatus, "neutral" | "success" | "warning"> = {
  draft: "neutral",
  active: "success",
  disabled: "warning",
};

export function FlowStatusBadge({ status }: { status: FollowupFlowStatus }) {
  const t = useT();
  const rd = useMarcaDasAutomacoes();
  // Protótipo v49: a régua está "Ligada" ou "Desligada" (o rascunho segue como rascunho).
  const rotulo = rd("estado") ? rotuloDoRedesign(t, status) : t(LABEL[status]);
  return (
    <Badge variant={VARIANT[status]} data-rd-automacoes={rd("estado")} data-rd-estado={rd("estado") ? status : undefined} aria-label={`${t("status")}: ${rotulo}`}>
      {rotulo}
    </Badge>
  );
}
