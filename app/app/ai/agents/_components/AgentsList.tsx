"use client";
import { useMemo, useState, type ReactNode } from "react";
import Link from "next/link";

import { AvisoDeLimiteDoPlano } from "@/components/billing/AvisoDeLimiteDoPlano";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Robot, Plus } from "@/lib/ui/icons";
import { useT } from "@/hooks/i18n/useT";
import { useRedesign } from "@/lib/redesign/contexto";
import { useMarcaDasMetricas } from "@/lib/redesign/metricas";
import { useMarcaDaIa, type PecaDaIa } from "@/lib/redesign/ia";
import { ordenarBarra, useAcaoNoTitulo } from "@/lib/redesign/acao-no-titulo";
import { useAgentsList } from "@/hooks/ai/useAgents";
import type { AgentRow } from "@/hooks/ai/useAgent";
import { AgentCard } from "./AgentCard";
import { AgentCardRd } from "./AgentCardRd";
import { AgentsListFiltrosRd, type FiltroRd } from "./AgentsListFiltrosRd";
import { AgentsListFilters, type StatusFilter } from "./AgentsListFilters";
import { deriveAgentStatus } from "./AgentStatusBadge";

interface Props {
  initialData: AgentRow[];
  canWrite: boolean;
  /** D-227: o teto de agentes do plano está cheio (frase pronta do servidor); `null` = pode criar. */
  motivoDoBloqueio?: string | null;
  /**
   * Só com a chave ligada: título e descrição da tela. Eles entram na faixa branca do v49,
   * junto da ação, da busca e dos chips (desligada, o cabeçalho é da página, como sempre).
   */
  cabecalho?: ReactNode;
}

/**
 * "Criar novo": desabilitado com o motivo quando o teto de agentes do plano foi atingido.
 * `marca` (só a chave ligada a preenche) deixa o CSS subir o botão para a faixa do título.
 */
function BotaoCriarAgente({
  motivo,
  className,
  marca,
}: {
  motivo: string | null;
  className?: string;
  marca?: PecaDaIa;
}) {
  const t = useT();
  const redesign = useRedesign();
  const rotulo = (
    <>
      <Plus size={14} aria-hidden className="mr-2" /> {redesign ? t("Novo agente") : t("Criar novo")}
    </>
  );
  if (motivo) {
    return (
      <div className="flex flex-col items-end" data-rd-ia={marca}>
        <Button className={className} disabled data-testid="criar-agente-bloqueado">
          {rotulo}
        </Button>
        <AvisoDeLimiteDoPlano motivo={motivo} testId="aviso-limite-de-agentes" />
      </div>
    );
  }
  return (
    <Link href="/app/ai/agents/new" data-rd-ia={marca}>
      <Button className={className}>{rotulo}</Button>
    </Link>
  );
}

export function AgentsList({ initialData, canWrite, motivoDoBloqueio = null, cabecalho }: Props) {
  const t = useT();
  const redesign = useRedesign();
  const rd = useMarcaDasMetricas();
  const rdIa = useMarcaDaIa();
  const acaoPrimeiro = useAcaoNoTitulo(1024);
  const { data, isLoading } = useAgentsList({ initialData });
  const [status, setStatus] = useState<StatusFilter>("all");
  const [query, setQuery] = useState("");
  const [showArchived, setShowArchived] = useState(false);
  const [filtroRd, setFiltroRd] = useState<FiltroRd>("todos");

  const agents = data ?? [];

  const contagensRd = useMemo(() => {
    const c: Record<FiltroRd, number> = { todos: 0, ligados: 0, desligados: 0, arquivados: 0 };
    for (const a of agents) {
      const s = deriveAgentStatus(a);
      if (s === "archived") c.arquivados += 1;
      else {
        c.todos += 1;
        if (s === "published") c.ligados += 1;
        else c.desligados += 1;
      }
    }
    return c;
  }, [agents]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return agents.filter((a) => {
      const s = deriveAgentStatus(a);
      if (redesign) {
        if (filtroRd === "arquivados" ? s !== "archived" : s === "archived") return false;
        if (filtroRd === "ligados" && s !== "published") return false;
        if (filtroRd === "desligados" && s === "published") return false;
        return !q || a.name.toLowerCase().includes(q);
      }
      if (!showArchived && s === "archived") return false;
      if (status !== "all" && s !== status) return false;
      if (q && !a.name.toLowerCase().includes(q)) return false;
      return true;
    });
  }, [agents, status, query, showArchived, redesign, filtroRd]);

  // Redesign: a faixa branca do topo (título + ação + busca + chips). Fica DENTRO da lista para
  // que busca e chips estejam nela, e a ação vem logo depois do título (a ordem do Tab = a visual).
  const faixaDoTopo = (comFiltros: boolean) => (
    <header
      className="flex flex-col gap-4"
      data-rd-metricas={rd("agentes-cabecalho")}
      data-rd-ia={rdIa("cabecalho")}
      data-rd-faixa={redesign ? "cabecalho" : undefined}
    >
      <div className="flex flex-wrap items-center justify-between gap-3.5" data-rd-ia={rdIa("faixa-topo")}>
        {cabecalho}
        {canWrite && comFiltros ? (
          <BotaoCriarAgente motivo={motivoDoBloqueio} marca={rdIa("acoes")} />
        ) : null}
      </div>
      {comFiltros ? (
        <AgentsListFiltrosRd
          query={query}
          onQueryChange={setQuery}
          filtro={filtroRd}
          onFiltro={setFiltroRd}
          contagens={contagensRd}
          visiveis={filtered.length}
        />
      ) : null}
    </header>
  );

  if (!isLoading && agents.length === 0) {
    return (
      <>
        {redesign ? faixaDoTopo(false) : null}
        <Card className="flex flex-col items-center gap-3 p-10 text-center" data-rd-metricas={rd("agentes-vazio")}>
          <Robot size={36} aria-hidden className="text-muted-foreground" />
          <h2 className="font-medium">{t("Nenhum agente configurado")}</h2>
          <p className="max-w-sm text-sm text-muted-foreground">
            {t(
              "Crie um agente para responder a conversas no WhatsApp com IA. Você configura prompt, tools, gatilhos e janela de contexto.",
            )}
          </p>
          {canWrite && <BotaoCriarAgente motivo={motivoDoBloqueio} className="mt-1" />}
        </Card>
      </>
    );
  }

  if (redesign) {
    return (
      <>
        {faixaDoTopo(true)}
        <div className="flex flex-col gap-4" data-rd-ia={rdIa("conteudo")}>
          {filtered.length === 0 ? (
            <Card className="p-8 text-center text-sm text-muted-foreground">
              {t("Nenhum agente corresponde aos filtros atuais.")}
            </Card>
          ) : (
            <ul className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3" data-rd-metricas={rd("agentes-grade")}>
              {filtered.map((agent) => (
                <li key={agent.id}>
                  <AgentCardRd agent={agent} canWrite={canWrite} />
                </li>
              ))}
            </ul>
          )}
        </div>
      </>
    );
  }

  return (
    <div className="flex flex-col gap-4" data-rd-ia={rdIa("conteudo")}>
      <div
        className="flex flex-wrap items-center justify-between gap-2"
        data-rd-metricas={rd("agentes-filtros")}
        data-rd-ia={rdIa("barra")}
      >
        {/* Com a ação na faixa do título (redesign, computador), ela vem antes no
            DOM para o Tab seguir a ordem que o olho lê; `key` só move o nó. */}
        {ordenarBarra(acaoPrimeiro, [
          redesign ? (
            <AgentsListFiltrosRd
              key="filtros"
              query={query}
              onQueryChange={setQuery}
              filtro={filtroRd}
              onFiltro={setFiltroRd}
              contagens={contagensRd}
              visiveis={filtered.length}
            />
          ) : (
            <AgentsListFilters
              key="filtros"
              status={status}
              onStatusChange={setStatus}
              query={query}
              onQueryChange={setQuery}
              showArchived={showArchived}
              onShowArchivedChange={setShowArchived}
            />
          ),
          canWrite ? <BotaoCriarAgente key="acao" motivo={motivoDoBloqueio} marca={rdIa("acoes")} /> : null,
        ])}
      </div>

      {filtered.length === 0 ? (
        <Card className="p-8 text-center text-sm text-muted-foreground">
          {t("Nenhum agente corresponde aos filtros atuais.")}
        </Card>
      ) : (
        <ul className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3" data-rd-metricas={rd("agentes-grade")}>
          {filtered.map((agent) => (
            <li key={agent.id}>
              {redesign ? (
                <AgentCardRd agent={agent} canWrite={canWrite} />
              ) : (
                <AgentCard agent={agent} canWrite={canWrite} />
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
