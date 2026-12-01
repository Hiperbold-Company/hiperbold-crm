"use client";
import { useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Switch } from "@/components/ui/switch";
import { corDoAvatar } from "@/components/inbox/redesign/marca";
import { useT } from "@/hooks/i18n/useT";
import type { AgentRow } from "@/hooks/ai/useAgent";
import { iniciaisDoNome } from "@/lib/ui/iniciais";
import { deriveAgentStatus } from "./AgentStatusBadge";
import { modeloEmVigor } from "./AgentCard";
import { AgentRowMenu } from "./AgentRowMenu";
import { pauseAgentAction, unpauseAgentAction } from "../_actions";

interface Props {
  agent: AgentRow;
  canWrite: boolean;
}

/**
 * O cartão de agente do protótipo v49 (AgentesIA.dc.html), só com a chave do redesign ligada.
 * Nome + selo Ligado/Desligado + interruptor, descrição, rodapé com o modelo em vigor e "Editar".
 * O interruptor é o pausar/despausar de sempre (as mesmas ações do menu "...", que segue no cartão).
 *
 * "Conversas atendidas no mês" vem da lista (`conversas_no_mes`); ausente, a linha some. Falta dado:
 * o número do WhatsApp do agente — não há vínculo agente-número na lista, e nada é inventado.
 */
export function AgentCardRd({ agent, canWrite }: Props) {
  const t = useT();
  const router = useRouter();
  const [pendente, iniciar] = useTransition();
  const status = deriveAgentStatus(agent);
  const arquivado = status === "archived";
  const ligado = status === "published";
  // Sem versão publicada o "ligar" só tiraria a pausa e o agente seguiria parado: a tela não
  // oferece um interruptor que mente. Publicar mora no editor.
  const semVersao = !agent.published_version_id && !agent.paused_at;
  const podeMexer = canWrite && !arquivado && !semVersao;

  function alternar(proximo: boolean) {
    iniciar(async () => {
      try {
        const res = await (proximo ? unpauseAgentAction(agent.id) : pauseAgentAction(agent.id));
        if (res.ok) {
          toast.success(proximo ? t("Agente reativado.") : t("Agente pausado."));
          router.refresh();
        } else {
          toast.error(res.message ?? `${t("Falha")}: ${res.error ?? "unknown"}`);
        }
      } catch {
        toast.error(t("Erro ao executar ação."));
      }
    });
  }

  const estado = arquivado ? "arquivado" : ligado ? "ligado" : "desligado";
  const rotuloDoSelo = arquivado ? t("Arquivado") : ligado ? t("Ligado") : t("Desligado");

  return (
    <Card className="flex h-full flex-col gap-3 p-4" data-rd-ia="agente-cartao">
      <div className="flex items-start gap-2.5" data-rd-ia="cartao-topo">
        <span data-rd-ia="avatar" data-rd-cor={corDoAvatar(agent.id)} aria-hidden>
          {iniciaisDoNome(agent.name) ?? "?"}
        </span>
        <div className="min-w-0 flex-1">
          <h3 className="truncate font-medium" title={agent.name}>
            {agent.name}
          </h3>
          <div data-rd-ia="selos">
            <span data-rd-ia="etiqueta" data-estado={estado}>
              {rotuloDoSelo}
            </span>
            {agent.is_default ? (
              <span data-rd-ia="etiqueta" data-estado="padrao">
                {t("default")}
              </span>
            ) : null}
          </div>
        </div>
        <Switch
          checked={ligado}
          disabled={!podeMexer || pendente}
          onCheckedChange={alternar}
          aria-label={`${t("Ligar ou desligar")} ${agent.name}`}
          title={semVersao ? t("Publique uma versão no editor para ligar o agente.") : undefined}
          data-rd-ia="interruptor"
        />
        {canWrite ? <AgentRowMenu agent={agent} /> : null}
      </div>
      {agent.description ? <p className="line-clamp-3 text-sm text-muted-foreground">{agent.description}</p> : null}
      {typeof agent.conversas_no_mes === "number" ? (
        <p className="text-xs text-muted-foreground" data-rd-ia="conversas-no-mes">
          <span className="font-medium text-foreground">{agent.conversas_no_mes}</span>{" "}
          {t("conversas atendidas no mês")}
        </p>
      ) : null}
      <div data-rd-ia="cartao-rodape" className="mt-auto flex items-center gap-2">
        <span className="min-w-0 flex-1 truncate text-xs text-muted-foreground" title={modeloEmVigor(agent)}>
          {modeloEmVigor(agent)}
        </span>
        <Link href={`/app/ai/agents/${agent.id}`}>
          <Button variant="outline" size="sm">
            {canWrite ? t("Editar") : t("Visualizar")}
          </Button>
        </Link>
      </div>
    </Card>
  );
}
