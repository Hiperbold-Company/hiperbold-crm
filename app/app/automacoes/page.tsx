import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";

import { requireAuth, resolveActiveOrg } from "@/lib/auth/server";
import { redesignNaRequisicao } from "@/lib/redesign/chave";
import { marcaDasAutomacoes } from "@/lib/redesign/automacoes";
import { ROLE_RANK } from "@/lib/auth/types";
import { traduzir } from "@/lib/i18n/dicionario";
import { bloqueioDoBotaoDeCriacao } from "@/lib/billing/planos/limite-de-agentes-e-automacoes";
import { logger } from "@/lib/logger";
import { createAdminClient } from "@/lib/supabase/admin";
import { createClient } from "@/lib/supabase/server";
import type { FollowupFlowPointerRow } from "@/hooks/followup/useFollowupFlows";
import { converterRegra, type RegraAntiga } from "@/lib/automacoes/converter-regra";
import { ultimaExecucaoPorPonteiro, type PonteiroDaLista, type RegraDaLista } from "@/lib/automacoes/lista-unica";
import { camposDeDataDoNegocio } from "@/lib/leads/campos-do-funil";
import { negociosCriadosPorAutomacao } from "@/lib/automacoes/negocios-criados";

import { AutomacoesList } from "./_components/AutomacoesList";
import { urlSemAcesso } from "@/lib/auth/url-do-403-servidor";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Automações" };

const COLUNAS = "id, name, status, active_version_id, handoff_policy, updated_at";
const COLUNAS_DOS_FOLLOWUPS = "id, name, status, surface, updated_at";
const COLUNAS_DAS_REGRAS =
  "id, name, is_active, last_run_at, updated_at, migrated_to_pointer_id, trigger_event, trigger_config, conditions, actions";
/** O mesmo teto da tela antiga de regras e da lista de fluxos: a lista não pagina, mas não lê sem fim. */
const LIMITE_POR_TIPO = 500;
const LIMITE_DE_EXECUCOES = 2000;

/**
 * Automações do CRM (0986): fluxos da superfície `automacao`, com o mesmo motor
 * dos follow-ups. Mexem no CRM (negócio, tag, campo, responsável, tarefa)
 * quando um lead é criado, entra numa etapa ou quando alguém as inicia.
 */
export default async function AutomacoesPage() {
  const user = await requireAuth();
  const t = (texto: string) => traduzir(texto, user.idioma);
  const rd = marcaDasAutomacoes(await redesignNaRequisicao());
  const activeOrg = await resolveActiveOrg(user);
  if (!activeOrg) redirect("/app");
  if (ROLE_RANK[activeOrg.role] < ROLE_RANK.manager) redirect(await urlSemAcesso());

  const supabase = await createClient();
  const org = activeOrg.orgId;
  // Lote 5 — tela única: as três fontes, sempre filtrando a organização ativa. Quem chega aqui é
  // gerente ou acima, o mesmo papel que a tela de regras e a edição de follow-ups exigem.
  const [{ data, error: erroDosFluxos }, { data: followups }, { data: regras }, { data: funis }, { data: etapas }] = await Promise.all([
    supabase
      .from("followup_flow_pointers")
      .select(COLUNAS)
      .eq("organization_id", org)
      .eq("surface", "automacao")
      .order("updated_at", { ascending: false })
      .limit(LIMITE_POR_TIPO),
    supabase
      .from("followup_flow_pointers")
      .select(COLUNAS_DOS_FOLLOWUPS)
      .eq("organization_id", org)
      .not("surface", "in", "(atendimento,automacao)")
      .order("updated_at", { ascending: false })
      .limit(LIMITE_POR_TIPO),
    supabase
      .from("automation_rules")
      .select(COLUNAS_DAS_REGRAS)
      .eq("organization_id", org)
      .order("updated_at", { ascending: false })
      .limit(LIMITE_POR_TIPO),
    supabase.from("crm_pipelines").select("id, name, settings").eq("organization_id", org),
    supabase.from("crm_stages").select("id, name, pipeline_id, is_archived, position").eq("organization_id", org).order("position"),
  ]);
  const ids = [...(data ?? []), ...(followups ?? [])].map((p) => p.id as string);
  const { data: execucoes } = ids.length
    ? await supabase
        .from("followup_enrollments")
        .select("pointer_id, started_at, status")
        .eq("organization_id", org)
        .in("pointer_id", ids)
        .order("started_at", { ascending: false })
        .limit(LIMITE_DE_EXECUCOES)
    : { data: [] };
  // Execuções começadas neste mês (UTC), por automação/follow-up. A leitura tem teto de 2000
  // linhas, as mais recentes primeiro: se bateu no teto, o mês pode estar cortado — aí não há
  // número honesto e a tela deixa o dado de fora.
  const inicioDoMes = new Date();
  const mesCorrente = `${inicioDoMes.getUTCFullYear()}-${String(inicioDoMes.getUTCMonth() + 1).padStart(2, "0")}`;
  const execucoesNoMes: Record<string, number> = {};
  // Falha = `dead` (esgotou as tentativas): o único status de falha do CHECK de followup_enrollments.
  const falhasNoMes: Record<string, number> = {};
  for (const e of (execucoes ?? []) as { pointer_id: string; started_at: string | null; status: string }[]) {
    if (!e.started_at?.startsWith(mesCorrente)) continue;
    execucoesNoMes[e.pointer_id] = (execucoesNoMes[e.pointer_id] ?? 0) + 1;
    if (e.status === "dead") falhasNoMes[e.pointer_id] = (falhasNoMes[e.pointer_id] ?? 0) + 1;
  }
  const contagemDoMesCompleta = (execucoes ?? []).length < LIMITE_DE_EXECUCOES;
  // B38/B39: negócios criados por cada automação (mês e mês anterior, fuso da empresa), só com a
  // chave do redesign ligada. Contagem no banco; falha vira `null` por automação e a lista segue.
  const negociosCriados = rd("pagina")
    ? await negociosCriadosPorAutomacao(supabase, org, (data ?? []).map((p) => p.id as string), activeOrg.timezone)
    : undefined;
  const regrasDaLista: RegraDaLista[] = (regras ?? []).map((r) => ({
    id: r.id as string,
    name: r.name as string,
    is_active: r.is_active as boolean,
    last_run_at: (r.last_run_at as string | null) ?? null,
    updated_at: r.updated_at as string,
    migrated_to_pointer_id: (r.migrated_to_pointer_id as string | null) ?? null,
    conversivel: converterRegra(r as unknown as RegraAntiga).conversivel,
  }));
  const nomeDoFunil = new Map((funis ?? []).map((f) => [f.id as string, f.name as string]));
  const etapasAtivas = (etapas ?? [])
    .filter((e) => !e.is_archived)
    .map((e) => ({ id: e.id as string, nome: `${nomeDoFunil.get(e.pipeline_id as string) ?? ""} › ${e.name as string}` }));
  const camposDeData = [
    ...new Map(
      (funis ?? []).flatMap((f) =>
        camposDeDataDoNegocio((f.settings as Record<string, unknown> | null) ?? null).map((c) => [c.key, { key: c.key, label: c.label }] as const),
      ),
    ).values(),
  ];

  // D-227: o teto de automações do plano bloqueia sempre; o botão diz o motivo antes de a pessoa tentar.
  const bloqueio = await bloqueioDoBotaoDeCriacao(createAdminClient(), activeOrg.orgId, "automacoes", user.idioma, logger);

  return (
    <div className="flex h-full flex-col gap-6 p-6" data-rd-automacoes={rd("pagina")}>
      <header className="flex flex-wrap items-start justify-between gap-3" data-rd-automacoes={rd("cabecalho")}>
        <div>
        <h1 className="text-2xl font-semibold tracking-tight" data-rd-automacoes={rd("titulo")}>{t("Automações")}</h1>
        <p className="text-sm text-text-muted" data-rd-automacoes={rd("descricao")}>
          {t(
            "Tudo o que trabalha sozinho num lugar só: automações, follow-ups e as regras antigas. Quando um lead chega ou muda de etapa, a automação cria negócio, põe tag, preenche campo, define responsável e cria tarefa.",
          )}
        </p>
        </div>
        {/* Porta da tela de chaves (lote 4): o bloco Requisição HTTP usa as chaves daqui. */}
        <Link href="/app/automacoes/chaves" className="text-sm font-medium text-accent underline-offset-4 hover:underline" data-testid="link-chaves-secretas" data-rd-automacoes={rd("link-secundario")}>
          {t("Chaves secretas")}
        </Link>
      </header>
      <AutomacoesList
        initialData={(data ?? []) as unknown as FollowupFlowPointerRow[]}
        followups={(followups ?? []) as unknown as PonteiroDaLista[]}
        regras={regrasDaLista}
        ultimasExecucoes={ultimaExecucaoPorPonteiro((execucoes ?? []) as { pointer_id: string; started_at: string | null }[])}
        execucoesNoMes={rd("pagina") && contagemDoMesCompleta ? execucoesNoMes : undefined}
        falhasNoMes={rd("pagina") && contagemDoMesCompleta ? falhasNoMes : undefined}
        negociosCriados={negociosCriados}
        etapas={etapasAtivas}
        camposDeData={camposDeData}
        motivoDoBloqueio={bloqueio.motivo}
        falhouNoServidor={Boolean(erroDosFluxos)}
      />
    </div>
  );
}
