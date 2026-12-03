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
 * É a marca da LINHA DO AUTOR ("IA · Agente de vendas", como no v49): vai no
 * início do texto que diz quem fez e traz o próprio separador " · " depois
 * dele (`separador={false}` quando nada vem a seguir). O nome do agente NÃO
 * aparece aqui — a linha do autor já o diz —, só no aria-label.
 *
 * Aparece quando `acaoDeIa` diz que um agente agiu — `ai`, ou `system` que
 * manteve o `actor_agent_id`. Não afirma lastro. Com o redesign desligado não
 * renderiza nada: as telas antigas ficam como estavam.
 */
export function SeloDeIA({
  actorKind,
  agentId,
  agentName,
  separador = true,
}: {
  actorKind: string | null | undefined;
  agentId?: string | null;
  agentName?: string | null;
  separador?: boolean;
}) {
  const redesign = useRedesign();
  const t = useT();
  if (!redesign || !acaoDeIa(actorKind ?? null, agentId)) return null;
  const nome = agentName?.trim() || null;
  return (
    <>
      <span
        data-selo-ia="autor"
        role="img"
        aria-label={nome ? `${t("Ação da IA")}: ${nome}` : t("Ação da IA")}
        className="inline-flex shrink-0 items-center gap-0.5 font-medium text-ia"
      >
        <Sparkle size={10} weight="fill" aria-hidden />
        <span aria-hidden>{t("IA")}</span>
      </span>
      {separador && <span aria-hidden> · </span>}
    </>
  );
}
