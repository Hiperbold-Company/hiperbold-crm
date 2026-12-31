import { redirect } from "next/navigation";

import { requireAuth, resolveActiveOrg } from "@/lib/auth/server";
import { ROLE_RANK, type VisibilityMode } from "@/lib/auth/types";
import {
  bloqueioDoBotao,
  estadoDoBloqueio,
  MOTIVO_CONTA_SUSPENSA_ASSINATURA,
  type BloqueioDoBotao,
} from "@/lib/billing/planos/estado-do-bloqueio";
import { moduloLigado } from "@/lib/instalacao/modulos";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { logger } from "@/lib/logger";
import { donoAoMoverLigado } from "@/lib/schemas/routing";
import { papelPode } from "@/lib/permissoes/resolver";
import { PipelinesClient, type EtapaDoFunil, type PipelineRow } from "./_client";
import { traduzir } from "@/lib/i18n/dicionario";
import { LinkDeAjudaDaTela } from "@/components/ajuda/LinkDeAjudaDaTela";
import { marcaDosAjustes } from "@/lib/redesign/ajustes";
import { redesignNaRequisicao } from "@/lib/redesign/chave";
import { urlSemAcesso } from "@/lib/auth/url-do-403-servidor";

export const dynamic = "force-dynamic";

/**
 * ⚠️ A PÁGINA É manager+, O EDITOR DE VOCABULÁRIO CONTINUA admin.
 *
 * O mapeamento do funil do agente mora aqui, e a rota que o grava exige manager
 * — é configuração de operação, não de estrutura da empresa. O Painel de
 * Evolução (também manager+) manda o dono da operação para cá quando aponta a
 * lacuna; se a página seguisse admin-only, o CTA levaria metade dos usuários
 * autorizados a um 403 e o ciclo "vejo o problema → conserto" morreria no meio.
 *
 * O editor de vocabulário/custom fields NÃO afrouxou: `updatePipelineConfig`
 * continua recusando quem não é admin no servidor, e a UI dele só é renderizada
 * para admin — esconder o que a ação recusaria é honestidade, não permissão nova.
 */
export default async function PipelinesSettingsPage() {
  const user = await requireAuth();
  const activeOrg = await resolveActiveOrg(user);
  if (!activeOrg) redirect("/app");
  if (!(user.is_platform_admin && !user.support) && ROLE_RANK[activeOrg.role] < ROLE_RANK.manager) {
    redirect(await urlSemAcesso());
  }
  const podeEditarConfig =
    (user.is_platform_admin && !user.support) || ROLE_RANK[activeOrg.role] >= ROLE_RANK.admin;

  // Duplicar funil cria funil: a mesma chave (`funis.editar`) que a rota exige e que o Kanban usa para
  // "Novo funil". Esconder o botão de quem receberia 403 é honestidade, não permissão nova.
  const podeDuplicar = papelPode(activeOrg.role, "funis.editar", activeOrg.permissoes);

  const supabase = await createClient();
  const { data } = await supabase
    .from("crm_pipelines")
    .select("id, name, slug, vocabulary, settings, is_default, is_client_pipeline")
    .eq("organization_id", activeOrg.orgId)
    .eq("is_archived", false)
    .order("position");

  const pipelines = (data ?? []) as PipelineRow[];

  // AS ETAPAS DE CADA FUNIL entram para o editor de `obrigatorio_em` (#1536):
  // sem elas a tela não tem o que oferecer como "exigir ao entrar aqui". A
  // leitura é a mesma da página (mesmo cliente, mesma organização) e vem PRONTA
  // do servidor: o editor não espera rede nenhuma para renderizar.
  //
  // `is_won`/`is_lost` entram POR CAUSA DA ENTRADA DO INBOX (#3011): card novo
  // não nasce em "Ganho", então a tela precisa saber quais etapas são de
  // FECHAMENTO para não oferecê-las como etapa de entrada.
  const { data: etapas } = await supabase
    .from("crm_stages")
    .select("id, pipeline_id, name, is_archived, is_won, is_lost")
    .eq("organization_id", activeOrg.orgId)
    .order("position", { ascending: true });
  const etapasPorFunil: Record<string, EtapaDoFunil[]> = {};
  for (const e of (etapas ?? []) as Array<EtapaDoFunil & { pipeline_id: string }>) {
    (etapasPorFunil[e.pipeline_id] ??= []).push(e);
  }
  const idioma = user.idioma;
  // #1907: sem o módulo `financeiro` não há comanda, e o interruptor do ganho some.
  const comandaDisponivel = podeEditarConfig && (await moduloLigado(createAdminClient(), "financeiro"));

  // A ajuda de "Negócio novo entra sem responsável" diz onde ligar o "quem move assume" quando a
  // empresa ainda não ligou. Service role com o filtro da organização da SESSÃO.
  const { data: empresa } = podeEditarConfig
    ? await createAdminClient().from("organizations").select("settings").eq("id", activeOrg.orgId).maybeSingle()
    : { data: null };
  const ajustesDaEmpresa = (empresa as { settings?: Record<string, unknown> | null } | null)?.settings;
  const donoAoMover = donoAoMoverLigado(ajustesDaEmpresa);
  // Ausente é o padrão do banco: o atendente vê os seus e os sem responsável.
  const visibilidade = (ajustesDaEmpresa?.visibility_mode as VisibilityMode | undefined) ?? "own_and_unassigned";

  // Fase F3, tarefa 9: "etapas_por_funil" é o único item POR FUNIL da matriz
  // (ver o comentário de `estado-do-bloqueio.ts`) — só entram os funis que
  // esta tela desenha, nunca todo `pipelineIds` da organização.
  const estado = await estadoDoBloqueio(
    createAdminClient(),
    activeOrg.orgId,
    { pipelineIds: pipelines.map((p) => p.id) },
    logger,
  );
  // Tarefa 2, fase F4: "etapas_por_funil" é uma das quatro chaves paradas
  // pela conta suspensa (ver estado-do-bloqueio.ts). O motivo fixo sai em
  // português da função de billing; aqui, no servidor, com `idioma` já
  // resolvido, ele ganha a tradução antes de atravessar para o componente
  // `use client`, igual para todo funil desta organização (a suspensão não
  // é por funil).
  const bloqueioPorFunil: Record<string, BloqueioDoBotao> = Object.fromEntries(
    pipelines.map((p) => {
      const bloqueio = bloqueioDoBotao(estado, "etapas_por_funil", p.id);
      return [
        p.id,
        bloqueio.suspensa
          ? { ...bloqueio, motivo: traduzir(MOTIVO_CONTA_SUSPENSA_ASSINATURA, idioma) }
          : bloqueio,
      ];
    }),
  );

  const ligado = await redesignNaRequisicao();
  const cliente = (
    <PipelinesClient
      pipelines={pipelines}
      etapas={etapasPorFunil}
      podeEditarConfig={podeEditarConfig}
      podeDuplicar={podeDuplicar}
      bloqueioPorFunil={bloqueioPorFunil}
      comandaDisponivel={comandaDisponivel}
      donoAoMover={donoAoMover}
      visibilidade={visibilidade}
    />
  );

  if (ligado) {
    // Onda 7 do redesign: cabeçalho de ponta a ponta (como o protótipo v49) e,
    // abaixo, «Seus funis» e o funil escolhido, que o próprio cliente desenha.
    return (
      <div className="flex h-full min-h-0 flex-col" data-rd-etapas="pagina">
        <header
          data-rd-ajustes={marcaDosAjustes(ligado)("cabecalho")}
          className="flex flex-col gap-1 border-b border-border bg-surface px-6 pb-3.5 pt-[18px]"
        >
          <h1>{traduzir("Etapas do funil", idioma)}</h1>
          <p className="m-0">
            {podeEditarConfig
              ? traduzir("As colunas de cada funil, o vocabulário do negócio e os motivos de perda.", idioma)
              : traduzir("As colunas de cada funil e para onde o agente leva o card em cada passo.", idioma)}
          </p>
          <LinkDeAjudaDaTela />
        </header>
        {cliente}
      </div>
    );
  }

  return (
    <div className="flex h-full flex-col gap-6 p-6">
      <header data-rd-ajustes={marcaDosAjustes(ligado)("cabecalho")}>
        <h1 className="text-2xl font-semibold tracking-tight">
          {traduzir("Etapas do funil", idioma)}
        </h1>
        <p className="text-sm text-muted-foreground">
          {traduzir("Para onde o agente leva o card em cada passo do atendimento", idioma)}
          {podeEditarConfig
            ? traduzir(", vocabulário, custom fields e motivos de perda", idioma)
            : ""}
          .
        </p>
        <LinkDeAjudaDaTela />
      </header>
      {cliente}
    </div>
  );
}
