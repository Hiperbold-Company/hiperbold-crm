"use client";

import { useT } from "@/hooks/i18n/useT";
import { acaoDeIa } from "@/lib/leads/activity-vocabulary";
import { useRedesign } from "@/lib/redesign/contexto";
import { Sparkle } from "@/lib/ui/icons";

/**
 * O selo "IA" do histórico de ações (novo visual). Um componente só, para a
 * timeline do negócio, a do contato, o painel da conversa e o relatório de
 * Atividades dizerem a mesma coisa do mesmo jeito.
 *
 * Aparece quando `acaoDeIa` diz que um agente agiu — `ai`, ou `system` que
 * manteve o `actor_agent_id`. Não afirma lastro. Com o redesign desligado não
 * renderiza nada: as telas antigas ficam como estavam.
 */
export function SeloDeIA({
  actorKind,
  agentId,
  agentName,
}: {
  actorKind: string | null | undefined;
  agentId?: string | null;
  agentName?: string | null;
}) {
  const redesign = useRedesign();
  const t = useT();
  if (!redesign || !acaoDeIa(actorKind ?? null, agentId)) return null;
  const nome = agentName?.trim() || null;
  return (
    <span
      data-selo-ia
      role="img"
      aria-label={nome ? `${t("Ação da IA")}: ${nome}` : t("Ação da IA")}
      className="inline-flex shrink-0 items-center gap-1 rounded-full border border-accent px-1.5 py-px text-2xs font-medium text-accent"
    >
      <Sparkle size={10} weight="fill" aria-hidden />
      <span aria-hidden>{t("IA")}</span>
      {nome && (
        <span aria-hidden className="font-normal">
          · {nome}
        </span>
      )}
    </span>
  );
}
