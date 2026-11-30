/**
 * O que o cartão da régua mostra além do nome (redesign, tela Follow-ups):
 * "Começa quando", "Tentativas", "Agente", as três contagens e a fila.
 *
 * Tudo sai de dado que já existe — nada novo no banco:
 * - gatilho: `followup_flow_pointers.trigger_config` (o disparo mora no ponteiro,
 *   não no grafo; o nó `trigger` dos follow-ups tem `config: {}`);
 * - tentativas: nós `action` do grafo da VERSÃO ATIVA (cada um manda uma mensagem);
 * - agente: `ai_agent_versions` publicadas com `followup.enabled` e o ponteiro em
 *   `flow_pointer_ids` (a mesma regra do portão `agent-followup-gate.ts`);
 * - retomadas / responderam / STOP: `followup_enrollments` (lane `followup`) e o
 *   `outcome` que o engine grava (`replied`, `opted_out`).
 *
 * Toda leitura filtra `organization_id` — a organização vem da sessão, nunca de
 * input — inclusive nas tabelas juntadas. Contagem é `count: 'exact', head: true`.
 * O módulo nunca lança por causa de dado estranho: o que não dá para afirmar fica
 * `null`, e a tela omite o item em vez de inventar.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import { STATUS_CANCELAVEIS } from "./vocabulario";

type Traduz = (texto: string) => string;

export interface ResumoDaRegua {
  /** Frase do gatilho já traduzida; `null` = gatilho que não sabemos descrever. */
  gatilho: string | null;
  /** Quantas mensagens a versão ativa manda; `null` = sem versão ativa. */
  tentativas: number | null;
  /** Nomes dos agentes que armam a régua; vazio = nenhum agente vinculado. */
  agentes: string[];
  retomadas: number;
  responderam: number;
  pararam: number;
}

export interface PonteiroDoResumo {
  id: string;
  active_version_id: string | null;
  trigger_config: unknown;
}

function registro(valor: unknown): Record<string, unknown> | null {
  return valor !== null && typeof valor === "object" && !Array.isArray(valor)
    ? (valor as Record<string, unknown>)
    : null;
}

/** "30 min", "2 h", "1 h 30 min", "3 dias". */
export function duracaoLegivel(minutos: number, t: Traduz): string {
  if (minutos < 60) return `${minutos} min`;
  if (minutos < 1440) {
    const h = Math.floor(minutos / 60);
    const m = minutos % 60;
    return m === 0 ? `${h} h` : `${h} h ${m} min`;
  }
  const d = Math.floor(minutos / 1440);
  const h = Math.floor((minutos % 1440) / 60);
  const dias = `${d} ${d === 1 ? t("dia") : t("dias")}`;
  return h === 0 ? dias : `${dias} ${h} h`;
}

/**
 * O gatilho em frase de gente. `nomeDaEtapa` só é lido pelo gatilho de etapa.
 * Cobre todo `kind` de `triggerConfigSchema`; kind desconhecido ou sem o
 * parâmetro obrigatório devolve `null` (a tela omite a linha).
 */
export function fraseDoGatilho(
  config: unknown,
  t: Traduz,
  nomeDaEtapa?: string | null,
): string | null {
  const c = registro(config);
  if (!c || typeof c.kind !== "string") return null;
  const params = registro(c.params);
  const limite = typeof params?.threshold_minutes === "number" ? params.threshold_minutes : null;

  switch (c.kind) {
    case "manual":
      return t("Manual, quando alguém inscreve o contato");
    case "webhook":
      return t("Quando uma automação (Webhooks) dispara");
    case "lead_created":
      return t("Quando um negócio é criado");
    case "appointment_no_show":
      return t("Quando a equipe confirma uma falta");
    case "case_opened":
      return t("Quando o agente pede ajuda de um humano");
    case "conversation_end":
      return t("Quando a conversa termina");
    case "stage_change":
      return nomeDaEtapa
        ? `${t("Quando um negócio entra na etapa")} «${nomeDaEtapa}»`
        : t("Quando um negócio muda de etapa");
    case "silence":
      return limite === null
        ? null
        : `${t("Quando o cliente fica sem responder por")} ${duracaoLegivel(limite, t)}`;
    case "inbound_after_silence":
      return limite === null
        ? null
        : `${t("Quando o cliente volta depois de")} ${duracaoLegivel(limite, t)} ${t("sem falar")}`;
    default:
      return null;
  }
}

/** Quantas mensagens o grafo manda: um nó `action` = uma tentativa. */
export function tentativasDoGrafo(graph: unknown): number | null {
  const g = registro(graph);
  if (!g || !Array.isArray(g.nodes)) return null;
  return g.nodes.filter((n) => registro(n)?.type === "action").length;
}

async function contar(
  consulta: PromiseLike<{ count: number | null; error: unknown }>,
): Promise<number> {
  const { count, error } = await consulta;
  return error ? 0 : (count ?? 0);
}

export async function carregarResumoDasReguas(
  supabase: SupabaseClient,
  orgId: string,
  ponteiros: PonteiroDoResumo[],
  t: Traduz,
): Promise<Record<string, ResumoDaRegua>> {
  if (ponteiros.length === 0) return {};

  // Etapas citadas por gatilhos de etapa.
  const etapaIds = new Set<string>();
  for (const p of ponteiros) {
    const c = registro(p.trigger_config);
    const id = c?.kind === "stage_change" ? registro(c.params)?.stage_id : null;
    if (typeof id === "string") etapaIds.add(id);
  }
  const versaoIds = [
    ...new Set(ponteiros.map((p) => p.active_version_id).filter((v): v is string => !!v)),
  ];

  const [etapas, versoes, agentesPublicados] = await Promise.all([
    etapaIds.size > 0
      ? supabase.from("crm_stages").select("id, name").eq("organization_id", orgId).in("id", [...etapaIds])
      : Promise.resolve({ data: [] as { id: string; name: string }[] }),
    versaoIds.length > 0
      ? supabase.from("followup_flow_versions").select("id, graph").eq("organization_id", orgId).in("id", versaoIds)
      : Promise.resolve({ data: [] as { id: string; graph: unknown }[] }),
    supabase.from("ai_agent_versions").select("agent_id, followup").eq("organization_id", orgId).eq("status", "published"),
  ]);

  const nomeDaEtapa = new Map((etapas.data ?? []).map((e) => [e.id, e.name]));
  const graphDaVersao = new Map((versoes.data ?? []).map((v) => [v.id, v.graph]));

  // pointer_id -> agent_ids (só agente com follow-up ligado, como no portão).
  const agentesDoPonteiro = new Map<string, Set<string>>();
  for (const row of (agentesPublicados.data ?? []) as Array<{ agent_id: string; followup: unknown }>) {
    const f = registro(row.followup);
    if (!f || f.enabled !== true || !Array.isArray(f.flow_pointer_ids)) continue;
    for (const pid of f.flow_pointer_ids) {
      if (typeof pid !== "string") continue;
      const set = agentesDoPonteiro.get(pid) ?? new Set<string>();
      set.add(row.agent_id);
      agentesDoPonteiro.set(pid, set);
    }
  }
  const agentIds = [...new Set([...agentesDoPonteiro.values()].flatMap((s) => [...s]))];
  const { data: agentes } = agentIds.length
    ? await supabase.from("ai_agents").select("id, name").eq("organization_id", orgId).in("id", agentIds)
    : { data: [] as { id: string; name: string }[] };
  const nomeDoAgente = new Map((agentes ?? []).map((a) => [a.id, a.name]));

  const base = () =>
    supabase
      .from("followup_enrollments")
      .select("id", { count: "exact", head: true })
      .eq("organization_id", orgId)
      .eq("lane", "followup");

  const resultado: Record<string, ResumoDaRegua> = {};
  await Promise.all(
    ponteiros.map(async (p) => {
      const c = registro(p.trigger_config);
      const stageId = c?.kind === "stage_change" ? registro(c.params)?.stage_id : null;
      const [retomadas, responderam, pararam] = await Promise.all([
        contar(base().eq("pointer_id", p.id)),
        contar(base().eq("pointer_id", p.id).eq("outcome", "replied")),
        contar(base().eq("pointer_id", p.id).eq("outcome", "opted_out")),
      ]);
      resultado[p.id] = {
        gatilho: fraseDoGatilho(
          p.trigger_config,
          t,
          typeof stageId === "string" ? (nomeDaEtapa.get(stageId) ?? null) : null,
        ),
        tentativas: p.active_version_id ? tentativasDoGrafo(graphDaVersao.get(p.active_version_id)) : null,
        agentes: [...(agentesDoPonteiro.get(p.id) ?? [])]
          .map((id) => nomeDoAgente.get(id))
          .filter((n): n is string => !!n)
          .sort((a, b) => a.localeCompare(b)),
        retomadas,
        responderam,
        pararam,
      };
    }),
  );
  return resultado;
}

/**
 * Itens pendentes na fila: inscrições vivas (as que a fila lista e deixa
 * cancelar) + promessas `schedule_followup` ainda agendadas. Mesmas duas fontes
 * e mesmos filtros de `GET /api/v1/ai/followups/queue`.
 */
export async function contarFilaPendente(supabase: SupabaseClient, orgId: string): Promise<number> {
  const [inscricoes, promessas] = await Promise.all([
    contar(
      supabase
        .from("followup_enrollments")
        .select("id", { count: "exact", head: true })
        .eq("organization_id", orgId)
        .eq("lane", "followup")
        .in("status", [...STATUS_CANCELAVEIS]),
    ),
    contar(
      supabase
        .from("cron_jobs")
        .select("id", { count: "exact", head: true })
        .eq("organization_id", orgId)
        .eq("kind", "at")
        .eq("job_kind", "followup_turn")
        .eq("enabled", true)
        .is("cancelled_at", null),
    ),
  ]);
  return inscricoes + promessas;
}
