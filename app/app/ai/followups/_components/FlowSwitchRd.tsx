"use client";
import { Switch } from "@/components/ui/switch";
import { useT } from "@/hooks/i18n/useT";
import { useDisableFollowupFlow } from "@/hooks/followup/useFollowupFlow";
import type { FollowupFlowStatus } from "@/hooks/followup/useFollowupFlows";

/**
 * O interruptor da régua no cartão (protótipo v49). Ligada = fluxo `active`.
 * Desligar chama a mesma rota de "desativar" do editor. Ligar uma régua que não está ativa exige
 * publicar uma versão, o que mora no editor — por isso fora de `active` ele fica travado, com o motivo.
 */
export function FlowSwitchRd({
  flowId,
  flowName,
  status,
  canWrite,
}: {
  flowId: string;
  flowName: string;
  status: FollowupFlowStatus;
  canWrite: boolean;
}) {
  const t = useT();
  const desativar = useDisableFollowupFlow(flowId);
  const ativa = status === "active";
  return (
    <Switch
      checked={ativa}
      disabled={!canWrite || !ativa || desativar.isPending}
      onCheckedChange={(proximo) => {
        if (!proximo) desativar.mutate();
      }}
      aria-label={`${t("Ligar ou desligar")} ${flowName}`}
      title={!ativa ? t("Para ligar, abra a régua e publique uma versão.") : undefined}
      data-rd-ia="interruptor"
    />
  );
}
