"use client";
/**
 * Tabs do detalhe de agent. Wave 12 (S-13.12) entrega Test, Runs e History.
 */
import * as React from "react";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useT } from "@/hooks/i18n/useT";
import { useMarcaDoAgente } from "@/lib/redesign/agente";
import { useMarcaDaIa } from "@/lib/redesign/ia";
import { AgentForm, type ChannelSessionLite } from "./AgentForm";
import type { CoberturaPorFunil } from "./FunisDoAgente";
import type { MaterialDoAcervo } from "./BasesDoAgente";
import type { FunilDaResposta } from "@/hooks/pipelines/usePipelines";
import { TestPanel } from "./TestPanel";
import { RunsTable } from "./RunsTable";
import { UsoDasCapacidades } from "./UsoDasCapacidades";
import { VersionHistory } from "./VersionHistory";
import { ProposalsPanel } from "./ProposalsPanel";
import type { ItensNomeados } from "@/lib/ai/agents/nomes-da-versao";
import type { AgentRow } from "@/hooks/ai/useAgent";
import type { AgentVersionRow } from "@/hooks/ai/useAgentVersions";
import type { CredentialRow } from "@/hooks/ai/useCredentials";

interface Props {
  /** Funis da org, para a marcação de escopo do agente (spec 17 passo 3). */
  funis?: FunilDaResposta[];
  /** Funis arquivados que seguem marcados no agente — ver `FunisDoAgente`. */
  funisArquivadosMarcados?: FunilDaResposta[];
  cobertura?: CoberturaPorFunil;
  /** O acervo da organização, para a seção "o que ele consulta" (0181). */
  materiais?: MaterialDoAcervo[];
  agent: AgentRow;
  draft: AgentVersionRow | null;
  published: AgentVersionRow | null;
  /** De onde o formulário se hidrata — ver `lib/ai/agents/versoes-da-tela.ts`. */
  base?: AgentVersionRow | null;
  /** Rascunho anterior à publicada: existe, mas não abre nem publica. */
  draftObsoleto?: AgentVersionRow | null;
  /** A impressão do conteúdo de `draft` — ver `AgentForm`. */
  impressaoDoRascunho?: string | null;
  /** A última versão que atendeu, quando não há nenhuma no ar — ver `AgentForm`. */
  ultimaNoAr?: AgentVersionRow | null;
  /** O nome do que as versões citam — ver `AgentForm`. */
  itensCitados?: ItensNomeados;
  versions: AgentVersionRow[];
  credentials: CredentialRow[];
  /** Provedores cuja chave veio na instalação — ver `AgentForm`. */
  provedoresDaInstalacao?: string[];
  /** Os provedores que a instalação oferece — ver `AgentForm`. */
  provedoresOferecidos?: readonly string[];
  /** `settings.llm` da organização: decide o modo em que o editor abre — ver `AgentForm`. */
  provedorPadrao?: string;
  modeloPadrao?: string;
  /** O modelo que a chave do plano pré-escolhe — ver `AgentForm`. */
  modeloDoPlano?: string;
  channelSessions: ChannelSessionLite[];
  routerMembership?: { routerId: string; routerName: string; channelSessionId: string; channelStatus: string | null } | null;
  readOnly?: boolean;
  organizationTimezone?: string;
  /** Módulo opcional `mcp_por_agente` ligado — ver `AgentForm`. */
  mcpPorAgente?: boolean;
}

export function AgentTabs(props: Props) {
  const t = useT();
  const rd = useMarcaDaIa();
  const rda = useMarcaDoAgente();
  const [tab, setTab] = React.useState<
    "configuration" | "test" | "capacidades" | "desempenho"
  >("configuration");
  const hasVersion = !!(props.draft || props.published);

  return (
    <Tabs
      value={tab}
      onValueChange={(v) => setTab(v as typeof tab)}
      className="flex flex-col gap-4"
    >
      <TabsList data-rd-ia={rd("abas")}>
        <TabsTrigger value="configuration">{t("Configuração")}</TabsTrigger>
        <TabsTrigger value="test" disabled={!hasVersion}>
          {t("Teste")}
        </TabsTrigger>
        <TabsTrigger value="capacidades">{t("Capacidades")}</TabsTrigger>
        {/* Execuções, Histórico de versões e Propostas numa aba só (oficial 1.132,
            fase 4 do plano do modo simples): são o diagnóstico do agente, e
            três abas para isso empurravam a fila para fora da tela no celular. */}
        <TabsTrigger value="desempenho">{t("Desempenho")}</TabsTrigger>
      </TabsList>

      <TabsContent value="configuration" className="m-0">
        <AgentForm
          mode="edit"
          agent={props.agent}
          draft={props.draft}
          published={props.published}
          base={props.base}
          draftObsoleto={props.draftObsoleto}
          impressaoDoRascunho={props.impressaoDoRascunho}
          ultimaNoAr={props.ultimaNoAr}
          itensCitados={props.itensCitados}
          credentials={props.credentials}
          provedoresDaInstalacao={props.provedoresDaInstalacao}
          provedoresOferecidos={props.provedoresOferecidos}
          provedorPadrao={props.provedorPadrao}
          modeloPadrao={props.modeloPadrao}
          modeloDoPlano={props.modeloDoPlano}
          channelSessions={props.channelSessions}
          funis={props.funis}
          funisArquivadosMarcados={props.funisArquivadosMarcados}
          cobertura={props.cobertura}
          materiais={props.materiais}
          routerMembership={props.routerMembership}
          readOnly={props.readOnly}
          organizationTimezone={props.organizationTimezone}
          mcpPorAgente={props.mcpPorAgente}
        />
      </TabsContent>

      <TabsContent value="test" className="m-0">
        <TestPanel
          agent={props.agent}
          draft={props.draft}
          published={props.published}
          readOnly={props.readOnly}
        />
      </TabsContent>

      <TabsContent value="capacidades" className="m-0">
        <UsoDasCapacidades agentId={props.agent.id} active={tab === "capacidades"} />
      </TabsContent>

      <TabsContent value="desempenho" className="m-0 space-y-4">
        <section data-rd-agente={rda("grupo")} className="space-y-2" aria-label={t("Execuções")}>
          <h3 data-rd-agente={rda("titulo")} className="text-sm font-semibold">{t("Execuções")}</h3>
          <RunsTable agentId={props.agent.id} active={tab === "desempenho"} />
        </section>
        <section data-rd-agente={rda("grupo")} className="space-y-2" aria-label={t("Histórico de versões")}>
          <h3 data-rd-agente={rda("titulo")} className="text-sm font-semibold">{t("Histórico de versões")}</h3>
          <VersionHistory
            agentId={props.agent.id}
            versions={props.versions}
            readOnly={props.readOnly}
          />
        </section>
        <section data-rd-agente={rda("grupo")} className="space-y-2" aria-label={t("Propostas")}>
          <h3 data-rd-agente={rda("titulo")} className="text-sm font-semibold">{t("Propostas")}</h3>
          <ProposalsPanel
            agentId={props.agent.id}
            active={tab === "desempenho"}
            readOnly={props.readOnly}
          />
        </section>
      </TabsContent>
    </Tabs>
  );
}
