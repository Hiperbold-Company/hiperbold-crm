import { redirect } from "next/navigation";

import { requireAuth, resolveActiveOrg } from "@/lib/auth/server";
import { ROLE_RANK } from "@/lib/auth/types";
import { traduzir } from "@/lib/i18n/dicionario";
import { createClient } from "@/lib/supabase/server";
import { comConversasNoMes } from "@/lib/ai/agents/conversas-no-mes";
import { COLUNAS_DO_AGENTE_NA_LISTA } from "@/lib/ai/agents/administracao";
import type { AgentRow } from "@/hooks/ai/useAgent";
import { bloqueioDoBotaoDeCriacao } from "@/lib/billing/planos/limite-de-agentes-e-automacoes";
import { createAdminClient } from "@/lib/supabase/admin";
import { AgentsList } from "./_components/AgentsList";
import { logger } from "@/lib/logger";
import { LinkDeAjudaDaTela } from "@/components/ajuda/LinkDeAjudaDaTela";
import { redesignNaRequisicao } from "@/lib/redesign/chave";
import { marcaDasMetricas } from "@/lib/redesign/metricas";
import { marcaDaIa } from "@/lib/redesign/ia";
import { urlSemAcesso } from "@/lib/auth/url-do-403-servidor";

export const dynamic = "force-dynamic";

/**
 * `versao_publicada` e `versoes_rascunho` vêm por join porque `ai_agents.model` é o valor do
 * CADASTRO: para `mcp_agent`, quem responde é `ai_agent_versions.model` da versão publicada (ou,
 * enquanto não há publicada, o que vale é o rascunho), e nem salvar nem publicar sincroniza a
 * coluna de cima. Sem estes joins a lista anunciaria para sempre o modelo escolhido no dia da
 * criação (visto em produção: cartão "Sonnet" para um rascunho em Luna).
 */
const AGENT_COLUMNS = COLUNAS_DO_AGENTE_NA_LISTA;

export default async function AgentsListPage() {
  const user = await requireAuth();
  const activeOrg = await resolveActiveOrg(user);
  if (!activeOrg) redirect("/app");
  if (ROLE_RANK[activeOrg.role] < ROLE_RANK.manager) {
    redirect(await urlSemAcesso());
  }

  const supabase = await createClient();
  const { data, error } = await supabase
    .from("ai_agents")
    .select(AGENT_COLUMNS)
    .eq("organization_id", activeOrg.orgId)
    .eq("versoes_rascunho.status", "draft")
    .order("created_at", { ascending: false });

  // Sem ler o `error`, "não consegui perguntar" e "você não tem agente nenhum"
  // pintam a MESMA tela — e a segunda é uma afirmação forte sobre o trabalho de
  // quem instalou. O join por nome de constraint (`versao_publicada`) acrescentou
  // uma causa nova de erro a esta consulta, então a distinção passou a importar.
  // Degradar para lista vazia continua sendo o comportamento (a tela não pode
  // quebrar), mas agora deixa rastro.
  if (error) {
    logger.error("[ai/agents] não consegui listar os agentes — a tela vai parecer vazia", {
      organization_id: activeOrg.orgId,
      detail: error.message.slice(0, 200),
    });
  }

  const agents = (await comConversasNoMes(
    createAdminClient(),
    activeOrg.orgId,
    (data ?? []) as unknown as AgentRow[],
  )) as AgentRow[];
  const canWrite = ROLE_RANK[activeOrg.role] >= ROLE_RANK.admin;
  const idioma = user.idioma;
  const rd = marcaDasMetricas(await redesignNaRequisicao());
  const rdIa = marcaDaIa(await redesignNaRequisicao());
  // D-227: o teto de agentes do plano bloqueia sempre; a tela diz o motivo antes de a pessoa tentar.
  const bloqueioDeCriar = canWrite
    ? await bloqueioDoBotaoDeCriacao(createAdminClient(), activeOrg.orgId, "agentes_ia", idioma, logger)
    : null;

  const textoDoCabecalho = (
    <div>
      <h1 className="text-2xl font-semibold tracking-tight">
        {traduzir("Agentes de IA", idioma)}
      </h1>
      <p className="text-sm text-muted-foreground">
        {rdIa("pagina")
          ? traduzir(
              "Cada agente é um atendente virtual: ele responde seus clientes no WhatsApp seguindo as instruções que você escrever.",
              idioma,
            )
          : traduzir("Configure o comportamento dos agentes que respondem no WhatsApp.", idioma)}
      </p>
      <LinkDeAjudaDaTela />
    </div>
  );

  return (
    <div className="flex h-full flex-col gap-6 p-6" data-rd-metricas={rd("agentes-tela")} data-rd-ia={rdIa("pagina")} data-rd-faixa={rdIa("pagina") ? "tela" : undefined}>
      {/* Com a chave ligada o cabeçalho mora DENTRO da lista: a faixa branca do v49
          reúne título, ação, busca e chips. Desligada, o cabeçalho é este, como sempre. */}
      {rdIa("pagina") ? null : (
        <header className="flex flex-wrap items-end justify-between gap-2" data-rd-metricas={rd("agentes-cabecalho")}>
          {textoDoCabecalho}
        </header>
      )}
      <AgentsList
        initialData={agents}
        canWrite={canWrite}
        motivoDoBloqueio={bloqueioDeCriar?.motivo ?? null}
        cabecalho={rdIa("pagina") ? textoDoCabecalho : undefined}
      />
    </div>
  );
}
