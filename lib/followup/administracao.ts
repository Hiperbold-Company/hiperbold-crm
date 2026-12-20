/**
 * ADMINISTRAR os fluxos de follow-up pela API — listar, ler, criar, editar, apagar, duplicar,
 * publicar, desativar e reverter.
 *
 * Quem chama: as rotas `/api/v1/ai/followup-flows/**` (sessão OU token `dsk_…`) e as tools MCP de
 * administração (`lib/mcp/tools/administracao-fase3.ts`). A tela usa as mesmas rotas. A regra é uma só:
 * duas implementações do "publicar" divergem no primeiro validador novo — e publicar põe mensagem
 * automática para cliente de verdade.
 *
 * ⚠️ A AUTORIZAÇÃO NÃO MORA AQUI. Cada porta confere papel/escopo (`manager` para escrever, como a tela)
 * e entrega a organização já resolvida de fonte confiável. O cliente `admin` é service role e BYPASSA a
 * RLS: todo SELECT/UPDATE/DELETE leva `organization_id` explícito, e fluxo/versão de outra organização
 * responde 404, igual ao inexistente.
 *
 * ⚠️ `created_by` da versão tem FK em `auth.users`: quem passa `responsavel` entrega a PESSOA da sessão ou
 * o dono da chave — nunca o id do token.
 *
 * ⚠️ PUBLICAR NÃO ENVIA NADA NA HORA, mas arma o gatilho: a partir dele o motor passa a matricular
 * contatos e a mandar as mensagens do fluxo. A validação semântica roda aqui, na hora de virar a chave.
 */
import {
  FRASE_COMENTARIO_SO_NO_MAX,
  comentarioDoInstagramNoPlano,
  grafoUsaComentarioDoInstagram,
} from "@/lib/automacoes/comentario-no-plano";
import {
  lerDestinoDoMoverAoResponder,
  MENSAGENS_DO_DESTINO_AO_RESPONDER,
  recusaDoDestinoAoResponder,
} from "@/lib/followup/destino-ao-responder";
import { grafoInicialDaAutomacao, referenciasDoGrafo } from "@/lib/automacoes/referencias";
import { mensagemDaRecusaDoPlano } from "@/lib/billing/planos/limite-de-conexoes";
import {
  CODIGO_RECUSA_DO_PLANO,
  STATUS_RECUSA_DO_PLANO,
  recusaDoPlano,
} from "@/lib/billing/planos/recusa-do-plano";
import type { SupabaseClient } from "@supabase/supabase-js";

import { ApiError } from "@/lib/api/types";
import type { Actor } from "@/lib/api/handlers/types";
import { MENSAGEM_DE_FALHA_INTERNA } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import type { ConexaoDoAviso } from "@/lib/automacoes/aviso-ao-atendente";
import { ehCanalDeWhatsapp } from "@/lib/channels/canal-de-whatsapp";
import { modoDeCampanhaDoCanal, transportaMensagem } from "@/lib/channels/capabilities";
import { modelosDaConexao } from "@/lib/channels/linha-do-espelho";
import { colunasDeAtorNoAudit } from "@/lib/audit/ator";
import { moduloLigado } from "@/lib/instalacao/modulos";
import { logger } from "@/lib/logger";
import { camposDeDataDoNegocio } from "@/lib/leads/campos-do-funil";

import { triggerConfigSchema, type FollowupFlowSurface } from "./api-schemas";
import { carregaEtapasCitadas } from "./etapas-citadas";
import { modelosQueOFluxoEnvia, type LinhaDeModeloDoCanal } from "./modelos-aprovados";
import { carregaModelosCitados } from "./modelos-citados";
import { flowGraphSchema, type FlowGraph } from "./graph-schema";
import { randomId } from "@/lib/random-id";
import { nomeDaCopia } from "./nome-da-copia";
import { publishFollowupFlowVersion } from "./publish";
import { rascunhoDoFluxo } from "@/lib/followup/rascunho";
import {
  algumCanalExigeModeloForaDaJanela,
  proximosDoGrafo,
  validateFlowForPublish,
  type ContextoDoPublish,
  type RoteiroDoPublish,
} from "./validate-publish";

export interface DepsDeFollowup {
  /** Leitura/escrita comum: o cliente da sessão (RLS) ou o de servidor do token — ambos com filtro de organização. */
  supabase: SupabaseClient;
  /** Service role (publicar, módulo opcional). Nunca sem `organization_id` explícito. */
  admin: SupabaseClient;
  organizationId: string;
  actor: Actor;
  /** Pessoa responsável (FK em auth.users): usuário da sessão ou dono da chave. */
  responsavel: string | null;
  requestId: string;
  /** Tradução das mensagens de recusa (a sessão traduz; a tool passa a identidade). */
  t?: (texto: string) => string;
}

const UUID_RX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const LIST_COLUMNS = "id, name, status, active_version_id, handoff_policy, updated_at";
export const DETAIL_COLUMNS =
  "id, name, status, active_version_id, draft_graph, handoff_policy, trigger_config, surface, created_at, updated_at";

const tr = (deps: DepsDeFollowup) => deps.t ?? ((texto: string) => texto);

function recusa(
  deps: DepsDeFollowup,
  status: number,
  code: string,
  message: string,
  details?: Record<string, unknown>,
): ApiError {
  return new ApiError(status, code, details, deps.requestId, message);
}

/** Falha do banco: o erro de verdade vai para o log; quem chama só recebe a frase fixa (D-135). */
function falhaInterna(deps: DepsDeFollowup, erro: unknown, code = "internal_error"): ApiError {
  const causa =
    erro instanceof Error
      ? erro.message
      : typeof erro === "string"
        ? erro
        : erro && typeof erro === "object" && typeof (erro as { message?: unknown }).message === "string"
          ? (erro as { message: string }).message
          : "desconhecido";
  logger.error("api.falha_interna", { code, request_id: deps.requestId, causa });
  return recusa(deps, 500, code, MENSAGEM_DE_FALHA_INTERNA);
}

function naoEncontrado(deps: DepsDeFollowup): ApiError {
  return recusa(deps, 404, "not_found", tr(deps)("Fluxo não encontrado."));
}

export function idValido(id: string): boolean {
  return UUID_RX.test(id);
}

// ---------------------------------------------------------------------------
// leitura
// ---------------------------------------------------------------------------

/**
 * `surface: "atendimento"` lista os roteiros de atendimento; sem ele, só os fluxos do RELÓGIO — a tela de
 * Follow-ups, o seletor de fluxos do agente e a ação de webhook "inscrever" leem daqui.
 */
export async function listarFluxos(
  deps: DepsDeFollowup,
  opts: { surface?: "atendimento" | "automacao" } = {},
): Promise<unknown[]> {
  const base = deps.supabase
    .from("followup_flow_pointers")
    .select(LIST_COLUMNS)
    .eq("organization_id", deps.organizationId);
  // Sem superfície: só os fluxos do RELÓGIO (follow-ups). Roteiro de atendimento
  // e Automações (0986) têm lista própria.
  const { data, error } = await (opts.surface
    ? base.eq("surface", opts.surface)
    : base.neq("surface", "automacao").neq("surface", "atendimento")
  ).order("updated_at", { ascending: false });
  if (error) throw falhaInterna(deps, error);
  return data ?? [];
}

/** O fluxo completo (rascunho, gatilho, política de handoff) e a linhagem de versões. */
export async function lerFluxo(deps: DepsDeFollowup, id: string): Promise<Record<string, unknown>> {
  const { data, error } = await deps.supabase
    .from("followup_flow_pointers")
    .select(DETAIL_COLUMNS)
    .eq("id", id)
    .eq("organization_id", deps.organizationId)
    .maybeSingle();
  if (error) throw falhaInterna(deps, error);
  if (!data) throw naoEncontrado(deps);

  // `.limit()` deliberadamente evitado: volume por fluxo é baixo (1 insert por publish).
  const { data: versionRows, error: versionsErr } = await deps.supabase
    .from("followup_flow_versions")
    .select("id, created_at")
    .eq("organization_id", deps.organizationId)
    .eq("pointer_id", id)
    .order("created_at", { ascending: false });
  if (versionsErr) throw falhaInterna(deps, versionsErr);

  // Rascunho ausente COM versão publicada: a tela abre o que está NO AR (ver `lib/followup/rascunho.ts`).
  const draft_graph = await rascunhoDoFluxo(
    deps.supabase,
    data as unknown as { draft_graph: unknown; active_version_id: string | null },
    deps.organizationId,
  );

  return {
    ...(data as unknown as Record<string, unknown>),
    draft_graph,
    versions_count: versionRows?.length ?? 0,
    previous_version_id: versionRows?.[1]?.id ?? null,
  };
}

// ---------------------------------------------------------------------------
// escrita
// ---------------------------------------------------------------------------

function auditar(
  deps: DepsDeFollowup,
  action:
    | "followup_flow.created"
    | "followup_flow.updated"
    | "followup_flow.deleted"
    | "followup_flow.duplicated"
    | "followup_flow.published"
    | "followup_flow.disabled"
    | "followup_flow.rolled_back",
  id: string,
  metadata?: Record<string, unknown>,
): void {
  void audit({
    action,
    ...colunasDeAtorNoAudit(deps.actor),
    organizationId: deps.organizationId,
    resourceType: "followup_flow_pointer",
    resourceId: id,
    requestId: deps.requestId,
    ...(metadata ? { metadata } : {}),
  });
}

/** Cria o fluxo em RASCUNHO (sem grafo, gatilho `manual`). Não publica nem arma nada. */
export async function criarFluxo(
  deps: DepsDeFollowup,
  entrada: { name: string; surface?: FollowupFlowSurface },
): Promise<{ id: string } & Record<string, unknown>> {
  // Roteiro de atendimento é módulo opcional da instalação (doc 64): desligado, a porta não existe.
  if (entrada.surface === "atendimento" && !(await moduloLigado(deps.admin, "fluxos_atendimento"))) {
    throw naoEncontrado(deps);
  }
  const { data: created, error } = await deps.supabase
    .from("followup_flow_pointers")
    .insert({
      organization_id: deps.organizationId,
      name: entrada.name,
      ...(entrada.surface !== undefined ? { surface: entrada.surface } : {}),
      // Automação nasce com o Início já de automação (gatilho manual) e o
      // `trigger_config` manual: os leitores do follow-up (varredura de
      // silêncio, retorno) nunca a confundem com um fluxo deles.
      ...(entrada.surface === "automacao"
        ? { draft_graph: grafoInicialDaAutomacao(), trigger_config: { kind: "manual" } }
        : {}),
    })
    .select("*")
    .single();
  if (error || !created) {
    if (error?.code === "23505") {
      throw recusa(deps, 409, "conflict", tr(deps)("Já existe um fluxo com este nome."));
    }
    const doPlano = recusaDoPlano(error);
    if (doPlano) {
      throw recusa(
        deps,
        STATUS_RECUSA_DO_PLANO,
        CODIGO_RECUSA_DO_PLANO,
        await mensagemDaRecusaDoPlano(doPlano, deps.admin, deps.organizationId),
      );
    }
    throw falhaInterna(deps, error ?? "followup_flow_insert_failed");
  }
  const linha = created as unknown as { id: string } & Record<string, unknown>;
  auditar(deps, "followup_flow.created", linha.id, { name: entrada.name });
  return linha;
}

const MENSAGEM_GATILHO_DE_AUTOMACAO =
  "Automação começa pelos gatilhos do bloco Início, não por gatilho de follow-up.";

/** A frase da recusa do funil do gatilho «Negócio criado» que não é desta organização. */
export const MENSAGEM_FUNIL_DO_GATILHO_FORA_DA_ORG =
  "O funil escolhido no gatilho não existe nesta empresa. Escolha outro funil ou deixe em branco.";

/**
 * O filtro de funil do gatilho «Negócio criado» precisa ser um funil DESTA organização: um id de
 * outra empresa (ou apagado) seria salvo e o fluxo nunca dispararia, sem aviso. Recusa com 422.
 */
async function conferirFunilDoGatilho(deps: DepsDeFollowup, triggerConfig: unknown): Promise<void> {
  const cfg = triggerConfig as { kind?: unknown; params?: { pipeline_id?: unknown } } | null | undefined;
  if (cfg?.kind !== "lead_created") return;
  const pipelineId = cfg.params?.pipeline_id;
  if (typeof pipelineId !== "string" || pipelineId.length === 0) return;
  const { data, error } = await deps.supabase
    .from("crm_pipelines")
    .select("id")
    .eq("id", pipelineId)
    .eq("organization_id", deps.organizationId)
    .maybeSingle();
  if (error) throw falhaInterna(deps, error);
  if (!data) {
    throw recusa(deps, 422, "validation_failed", tr(deps)(MENSAGEM_FUNIL_DO_GATILHO_FORA_DA_ORG), {
      campo: "trigger_config.params.pipeline_id",
    });
  }
}

export async function alterarFluxo(
  deps: DepsDeFollowup,
  id: string,
  patch: Record<string, unknown>,
): Promise<unknown> {
  const { data: existing, error: fetchErr } = await deps.supabase
    .from("followup_flow_pointers")
    .select("id, surface")
    .eq("id", id)
    .eq("organization_id", deps.organizationId)
    .maybeSingle();
  if (fetchErr) throw falhaInterna(deps, fetchErr);
  if (!existing) throw naoEncontrado(deps);
  // Automação (0986): os gatilhos moram no Início do grafo. O `trigger_config`
  // do ponteiro fica manual para nenhum leitor do relógio a matricular.
  if (
    (existing as { surface?: string }).surface === "automacao" &&
    patch.trigger_config !== undefined &&
    (patch.trigger_config as { kind?: string } | null)?.kind !== "manual"
  ) {
    throw recusa(deps, 422, "validation_failed", tr(deps)(MENSAGEM_GATILHO_DE_AUTOMACAO));
  }
  if (patch.trigger_config !== undefined) await conferirFunilDoGatilho(deps, patch.trigger_config);

  if (Object.keys(patch).length === 0) {
    const { data: unchanged, error: reloadErr } = await deps.supabase
      .from("followup_flow_pointers")
      .select(DETAIL_COLUMNS)
      .eq("id", id)
      .eq("organization_id", deps.organizationId)
      .single();
    if (reloadErr || !unchanged) throw falhaInterna(deps, reloadErr ?? "reload_failed");
    return unchanged;
  }

  const { data: updated, error: updErr } = await deps.supabase
    .from("followup_flow_pointers")
    .update({ ...patch, updated_at: new Date().toISOString() })
    .eq("id", id)
    .eq("organization_id", deps.organizationId)
    .select(DETAIL_COLUMNS)
    .single();
  if (updErr || !updated) {
    if (updErr?.code === "23505") {
      throw recusa(deps, 409, "conflict", tr(deps)("Já existe um fluxo com este nome."));
    }
    // O banco recusa gatilho de relógio em roteiro de atendimento (0394, `followup_flow_pointers_roteiro_so_manual`).
    if (updErr?.code === "23514") {
      throw recusa(
        deps,
        422,
        "validation_failed",
        tr(deps)("Roteiro de atendimento começa por palavra-gatilho ou pelo roteador, não por gatilho de follow-up."),
      );
    }
    throw falhaInterna(deps, updErr ?? "followup_flow_update_failed");
  }
  auditar(deps, "followup_flow.updated", id, { fields_changed: Object.keys(patch) });
  return updated;
}

export async function apagarFluxo(deps: DepsDeFollowup, id: string): Promise<{ id: string }> {
  const { data: existing, error: fetchErr } = await deps.supabase
    .from("followup_flow_pointers")
    .select("id")
    .eq("id", id)
    .eq("organization_id", deps.organizationId)
    .maybeSingle();
  if (fetchErr) throw falhaInterna(deps, fetchErr);
  if (!existing) throw naoEncontrado(deps);

  // Enrollment referencia version_id; pointer referencia active_version_id. Soltar o relógio nessa ordem evita 23503.
  const { error: enrErr } = await deps.supabase
    .from("followup_enrollments")
    .delete()
    .eq("pointer_id", id)
    .eq("organization_id", deps.organizationId);
  if (enrErr) throw falhaInterna(deps, enrErr);

  const { error: unpinErr } = await deps.supabase
    .from("followup_flow_pointers")
    .update({ active_version_id: null, updated_at: new Date().toISOString() })
    .eq("id", id)
    .eq("organization_id", deps.organizationId);
  if (unpinErr) throw falhaInterna(deps, unpinErr);

  const { error: verErr } = await deps.supabase
    .from("followup_flow_versions")
    .delete()
    .eq("pointer_id", id)
    .eq("organization_id", deps.organizationId);
  if (verErr) throw falhaInterna(deps, verErr);

  const { error: delErr } = await deps.supabase
    .from("followup_flow_pointers")
    .delete()
    .eq("id", id)
    .eq("organization_id", deps.organizationId);
  if (delErr) throw falhaInterna(deps, delErr);

  auditar(deps, "followup_flow.deleted", id);
  return { id };
}

const SOURCE_COLUMNS = "id, name, draft_graph, trigger_config, handoff_policy, surface, active_version_id";

/** Troca, em todo texto do grafo, o id `de` (sem caixa) pelo id `para`. */
function trocarIdNoGrafo<T>(valor: T, de: string, para: string): T {
  const alvo = de.toLowerCase();
  const troca = (v: unknown, nivel: number): unknown => {
    if (nivel > 64) return v;
    if (typeof v === "string") return v.toLowerCase() === alvo ? para : v;
    if (Array.isArray(v)) return v.map((x) => troca(x, nivel + 1));
    if (v && typeof v === "object") {
      return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, troca(x, nivel + 1)]));
    }
    return v;
  };
  return troca(valor, 0) as T;
}

/** Clona o ponteiro como rascunho — nunca publica nem passa a mandar mensagem. */
export async function duplicarFluxo(deps: DepsDeFollowup, id: string): Promise<{ id: string } & Record<string, unknown>> {
  const { data: origem, error: fetchErr } = await deps.supabase
    .from("followup_flow_pointers")
    .select(SOURCE_COLUMNS)
    .eq("id", id)
    .eq("organization_id", deps.organizationId)
    .maybeSingle();
  if (fetchErr) throw falhaInterna(deps, fetchErr);
  if (!origem) throw naoEncontrado(deps);

  const { data: nomes, error: nomesErr } = await deps.supabase
    .from("followup_flow_pointers")
    .select("name")
    .eq("organization_id", deps.organizationId);
  if (nomesErr) throw falhaInterna(deps, nomesErr);

  const draft_graph = await rascunhoDoFluxo(
    deps.supabase,
    origem as { draft_graph: unknown; active_version_id: string | null },
    deps.organizationId,
  );
  const nome = nomeDaCopia(
    String(origem.name),
    (nomes ?? []).map((r) => String((r as { name: string }).name)),
  );
  // O grafo e o gatilho podem citar o próprio fluxo («Iniciar outra automação»
  // apontando para si; «iniciada pela automação» com ela mesma). Na cópia, essa citação passa a ser a CÓPIA — senão ela iniciaria o
  // original. O id nasce aqui para tudo sair numa escrita só.
  const novoId = randomId();

  const { data: copia, error: insErr } = await deps.supabase
    .from("followup_flow_pointers")
    .insert({
      id: novoId,
      organization_id: deps.organizationId,
      name: nome,
      status: "draft",
      draft_graph: trocarIdNoGrafo(draft_graph, id, novoId),
      trigger_config: trocarIdNoGrafo(origem.trigger_config, id, novoId),
      handoff_policy: origem.handoff_policy,
      surface: origem.surface ?? "followup",
    })
    .select("*")
    .single();
  if (insErr || !copia) {
    if (insErr?.code === "23505") {
      throw recusa(deps, 409, "conflict", tr(deps)("Já existe um fluxo com este nome."));
    }
    const doPlano = recusaDoPlano(insErr);
    if (doPlano) {
      throw recusa(
        deps,
        STATUS_RECUSA_DO_PLANO,
        CODIGO_RECUSA_DO_PLANO,
        await mensagemDaRecusaDoPlano(doPlano, deps.admin, deps.organizationId),
      );
    }
    throw falhaInterna(deps, insErr ?? "followup_flow_duplicate_failed");
  }
  const linha = copia as unknown as { id: string } & Record<string, unknown>;
  auditar(deps, "followup_flow.duplicated", linha.id, { source_pointer_id: id, name: nome });
  return linha;
}

/** `status='disabled'`. Já desativado é no-op (sem novo audit). */
export async function desativarFluxo(deps: DepsDeFollowup, id: string): Promise<unknown> {
  const { data: existing, error: fetchErr } = await deps.supabase
    .from("followup_flow_pointers")
    .select("id, status")
    .eq("id", id)
    .eq("organization_id", deps.organizationId)
    .maybeSingle();
  if (fetchErr) throw falhaInterna(deps, fetchErr);
  if (!existing) throw naoEncontrado(deps);
  if (existing.status === "disabled") return { id, status: "disabled" };

  const { data: updated, error: updErr } = await deps.supabase
    .from("followup_flow_pointers")
    .update({ status: "disabled", updated_at: new Date().toISOString() })
    .eq("id", id)
    .eq("organization_id", deps.organizationId)
    .select("id, status, updated_at")
    .single();
  if (updErr || !updated) throw falhaInterna(deps, updErr ?? "followup_flow_disable_failed");
  auditar(deps, "followup_flow.disabled", id);
  return updated;
}

/**
 * Aponta o fluxo para uma versão JÁ existente dele (linhagem `pointer_id`), sem criar versão nova e sem forçar
 * `status='active'`: se estava desativado, continua desativado.
 */
export async function reverterFluxo(deps: DepsDeFollowup, id: string, versionId: string): Promise<unknown> {
  const { data: pointer, error: fetchErr } = await deps.supabase
    .from("followup_flow_pointers")
    .select("id")
    .eq("id", id)
    .eq("organization_id", deps.organizationId)
    .maybeSingle();
  if (fetchErr) throw falhaInterna(deps, fetchErr);
  if (!pointer) throw naoEncontrado(deps);

  const { data: version, error: versionErr } = await deps.supabase
    .from("followup_flow_versions")
    .select("id")
    .eq("id", versionId)
    .eq("organization_id", deps.organizationId)
    .eq("pointer_id", id)
    .maybeSingle();
  if (versionErr) throw falhaInterna(deps, versionErr);
  if (!version) throw recusa(deps, 404, "not_found", tr(deps)("Version não encontrada."));

  const { data: updated, error: updErr } = await deps.supabase
    .from("followup_flow_pointers")
    .update({ active_version_id: version.id, updated_at: new Date().toISOString() })
    .eq("id", id)
    .eq("organization_id", deps.organizationId)
    .select("id, status, active_version_id, updated_at")
    .single();
  if (updErr || !updated) throw falhaInterna(deps, updErr ?? "followup_flow_rollback_failed");
  auditar(deps, "followup_flow.rolled_back", id, { version_id: version.id });
  return updated;
}

/**
 * Valida o `draft_graph` (estrutura e semântica) e publica atomicamente por `fn_publish_followup_flow_version`
 * (migration 0056; EXECUTE só para service role). 422 `validation_failed` com `details.errors` se o rascunho
 * faltar ou for reprovado.
 */
/** Quem grava a versão publicada. O padrão é `fn_publish_followup_flow_version`; a conversão de regra antiga (lote 5) troca pela função que também desliga a regra, na mesma transação. */
export type PublicadorDeVersao = typeof publishFollowupFlowVersion;

export async function publicarFluxo(
  deps: DepsDeFollowup,
  id: string,
  publicar: PublicadorDeVersao = publishFollowupFlowVersion,
): Promise<unknown> {
  const t = tr(deps);
  const admin = deps.admin;
  const orgId = deps.organizationId;

  const { data: pointer, error: fetchErr } = await admin
    .from("followup_flow_pointers")
    .select("id, draft_graph, trigger_config, surface")
    .eq("id", id)
    .eq("organization_id", orgId)
    .maybeSingle();
  if (fetchErr) throw falhaInterna(deps, fetchErr);
  if (!pointer) throw naoEncontrado(deps);
  if (!deps.responsavel) {
    throw recusa(deps, 403, "forbidden", "Não foi possível identificar quem responde por esta chave.");
  }

  // Roteiro de atendimento: só com o módulo ligado, e só começa por palavra-gatilho ou roteador — nunca pelo relógio.
  const surface = (pointer.surface ?? "followup") as FollowupFlowSurface;
  if (surface === "automacao" && ((pointer.trigger_config as { kind?: string } | null)?.kind ?? "manual") !== "manual") {
    throw recusa(deps, 422, "trigger_kind_not_implemented", t(MENSAGEM_GATILHO_DE_AUTOMACAO));
  }
  if (surface === "atendimento") {
    if (!(await moduloLigado(admin, "fluxos_atendimento"))) throw naoEncontrado(deps);
    const kind = (pointer.trigger_config as { kind?: string } | null)?.kind ?? "manual";
    if (kind !== "manual") {
      throw recusa(
        deps,
        422,
        "trigger_kind_not_implemented",
        t("Roteiro de atendimento começa por palavra-gatilho ou pelo roteador, não por gatilho de follow-up."),
      );
    }
  }

  // ⚠️ ALLOWLIST, NÃO DENYLIST: `trigger_config` é jsonb SEM CHECK e este publish lê a linha CRUA. Kind só entra
  // aqui DEPOIS de ter motor de enrollment vivo — senão o fluxo fica `active` e nunca matricula ninguém.
  const KINDS_COM_MOTOR = new Set([
    "manual",
    "webhook",
    "silence",
    "stage_change",
    "case_opened",
    "appointment_no_show",
    "inbound_after_silence",
    "lead_created",
  ]);
  const trigger = (pointer.trigger_config ?? { kind: "manual" }) as {
    kind?: string;
    params?: { stage_id?: string };
    move_to_stage_on_reply?: unknown;
  };
  const triggerKind = trigger.kind ?? "manual";
  if (!KINDS_COM_MOTOR.has(triggerKind)) {
    throw recusa(
      deps,
      422,
      "trigger_kind_not_implemented",
      `O gatilho «${triggerKind}» não está disponível — use Etapa do funil, Silêncio ou Manual.`,
    );
  }

  // ⚠️ ETAPA QUE NÃO EXISTE MAIS É FLUXO MORTO COM CARA DE VIVO: a recusa é aqui, quando há quem corrija.
  if (triggerKind === "stage_change") {
    const stageId = trigger.params?.stage_id;
    if (!stageId || !UUID_RX.test(stageId)) {
      throw recusa(
        deps,
        422,
        "trigger_stage_missing",
        t("Escolha a etapa do funil que dispara este fluxo antes de publicar."),
      );
    }
    const { data: stage, error: stageErr } = await admin
      .from("crm_stages")
      .select("id, name, is_archived, pipeline_id")
      .eq("id", stageId)
      .eq("organization_id", orgId)
      .maybeSingle();
    if (stageErr) throw falhaInterna(deps, stageErr);
    if (!stage) {
      throw recusa(
        deps,
        422,
        "trigger_stage_not_found",
        t("A etapa escolhida para o gatilho não existe mais neste funil — escolha outra."),
      );
    }
    if (stage.is_archived) {
      throw recusa(
        deps,
        422,
        "trigger_stage_archived",
        `A etapa «${stage.name}» está arquivada e nunca receberia um negócio — escolha uma etapa ativa.`,
      );
    }

    // «Mover ao responder»: a etapa de destino é conferida AQUI, e não só pela tela — a API, a importação
    // e a portabilidade também gravam o campo. Arquivada, de ganho, de perda e de outro funil são recusadas.
    const destinoId = trigger.move_to_stage_on_reply;
    if (typeof destinoId === "string" && destinoId.length > 0) {
      const destino = await lerDestinoDoMoverAoResponder(admin, orgId, destinoId);
      if ("erro" in destino) throw falhaInterna(deps, destino.erro);
      const motivo = recusaDoDestinoAoResponder(destino.etapa, stage.pipeline_id as string | null);
      if (motivo) {
        throw recusa(
          deps,
          422,
          "move_to_stage_on_reply_invalid",
          t(MENSAGENS_DO_DESTINO_AO_RESPONDER[motivo]),
        );
      }
    }
  }

  if (!pointer.draft_graph) {
    throw recusa(deps, 422, "validation_failed", t("Fluxo não tem rascunho pronto para publicar."), {
      errors: [
        {
          node_id: null,
          code: "no_trigger",
          message: t("draft_graph ausente — monte o fluxo antes de publicar."),
        },
      ],
    });
  }

  const graph = pointer.draft_graph as unknown as FlowGraph;
  // D-227: gatilho de comentário do Instagram só com o recurso no plano. Leitura que falha nega.
  if (
    surface === "automacao" &&
    grafoUsaComentarioDoInstagram(graph) &&
    !(await comentarioDoInstagramNoPlano(admin, orgId, logger))
  ) {
    throw recusa(deps, STATUS_RECUSA_DO_PLANO, CODIGO_RECUSA_DO_PLANO, t(FRASE_COMENTARIO_SO_NO_MAX));
  }
  // Rascunho malformado (nó sem `actions`/`checks`) faria as leituras abaixo e a
  // própria validação lançarem, e a publicação virar 500. O motor usa este mesmo
  // schema para rodar, então o que ele recusa nunca rodaria.
  const forma = flowGraphSchema.safeParse(graph);
  if (!forma.success) {
    const nos = (graph as { nodes?: unknown }).nodes;
    const ids = new Set(
      forma.error.issues.map(({ path }) => {
        const no = path[0] === "nodes" && Array.isArray(nos) ? (nos[path[1] as number] as { id?: unknown } | null) : null;
        return typeof no?.id === "string" ? no.id : null;
      }),
    );
    throw recusa(deps, 422, "validation_failed", t("Fluxo reprovado na validação de publish."), {
      errors: [...ids].map((node_id) => ({
        node_id,
        code: "configuracao_invalida",
        message: t("Há um bloco com a configuração incompleta. Abra o bloco, preencha e salve antes de publicar."),
      })),
    });
  }
  // Automação: todo funil e etapa citados têm de ser DESTA organização — o
  // motor executa com a service role.
  let automacao: ContextoDoPublish["automacao"];
  const referencias = referenciasDoGrafo(graph);
  if (surface === "automacao") {
    const { funis, etapas, pessoas, fontes, automacoes, segredos } = referencias;
    const vazio = Promise.resolve({ data: [], error: null });
    const [rf, re, rp, rs] = await Promise.all([
      funis.length ? admin.from("crm_pipelines").select("id").eq("organization_id", orgId).in("id", funis) : vazio,
      etapas.length ? admin.from("crm_stages").select("id").eq("organization_id", orgId).in("id", etapas) : vazio,
      pessoas.length
        ? admin
            .from("user_organizations")
            .select("user_id")
            .eq("organization_id", orgId)
            .in("user_id", pessoas)
            .is("revoked_at", null)
        : vazio,
      fontes.length ? admin.from("webhook_sources").select("id").eq("organization_id", orgId).in("id", fontes) : vazio,
    ]);
    if (rf.error) throw falhaInterna(deps, rf.error);
    if (re.error) throw falhaInterna(deps, re.error);
    if (rp.error) throw falhaInterna(deps, rp.error);
    if (rs.error) throw falhaInterna(deps, rs.error);
    if ((rf.data ?? []).length !== funis.length || (re.data ?? []).length !== etapas.length) {
      throw recusa(deps, 422, "validation_failed", t("Uma etapa ou funil escolhido não existe mais. Escolha de novo na lista."));
    }
    // Pessoa e fonte de captação também: o motor grava dono, tarefa e aviso com a service role.
    if (new Set((rp.data ?? []).map((r) => (r as { user_id: string }).user_id)).size !== pessoas.length) {
      throw recusa(deps, 422, "validation_failed", t("Uma pessoa escolhida não faz mais parte da equipe. Escolha de novo na lista."));
    }
    if ((rs.data ?? []).length !== fontes.length) {
      throw recusa(deps, 422, "validation_failed", t("Uma fonte de captação escolhida não existe mais. Escolha de novo na lista."));
    }
    // "Iniciar outra automação": só automações DESTA organização (o motor inicia com a service role).
    const outras = automacoes.filter((a) => a !== id);
    const ra = outras.length
      ? await admin
          .from("followup_flow_pointers")
          .select("id")
          .eq("organization_id", orgId)
          .eq("surface", "automacao")
          .in("id", outras)
      : { data: [], error: null };
    if (ra.error) throw falhaInterna(deps, ra.error);
    // Bloco "Requisição HTTP": só chave do cofre DESTA organização (o motor decifra com a service role).
    // Com o nome e os endereços permitidos (migration 1007): o publish recusa a chave mandada para outro host.
    const rk = segredos.length
      ? await admin
          .from("automacao_segredos")
          .select("id, nome, hosts_permitidos")
          .eq("organization_id", orgId)
          .in("id", segredos)
      : { data: [], error: null };
    if (rk.error) throw falhaInterna(deps, rk.error);
    const linhasDasChaves = (rk.data ?? []) as Array<{ id: string; nome: string; hosts_permitidos: string[] | null }>;
    automacao = {
      pointerId: id,
      existentes: new Set((ra.data ?? []).map((r) => (r as { id: string }).id)),
      segredosExistentes: new Set(linhasDasChaves.map((r) => r.id)),
      destinosDosSegredos: new Map(
        linhasDasChaves.map((r) => [r.id, { nome: r.nome, hosts_permitidos: r.hosts_permitidos ?? null }]),
      ),
    };
  }
  // A regra de etapa guarda o `stage_id`, e só o banco diz se a etapa existe e está ativa.
  const citadas = await carregaEtapasCitadas(admin, orgId, graph.nodes);
  if (!citadas.ok) throw falhaInterna(deps, citadas.mensagem);
  // O motor lança a cada envio quando o modelo do passo não existe NESTA org
  // (fluxo importado de outra conta, ou modelo apagado) — seguimento do #3056.
  const modelos = await carregaModelosCitados(admin, orgId, graph.nodes);
  if (!modelos.ok) throw falhaInterna(deps, modelos.mensagem);

  // Roteiro: para onde os OUTROS roteiros ativos encadeiam — recusa a publicação que fecharia um ciclo A → B → A.
  let roteiro: RoteiroDoPublish | undefined;
  if (surface === "atendimento") {
    const { data: ativos, error: ativosErr } = await admin
      .from("followup_flow_pointers")
      .select("id, name, active_version_id")
      .eq("organization_id", orgId)
      .eq("surface", "atendimento")
      .eq("status", "active")
      .neq("id", id);
    if (ativosErr) throw falhaInterna(deps, ativosErr);
    const versoes = (ativos ?? []).flatMap((r) => (r.active_version_id ? [r.active_version_id as string] : []));
    const grafos = new Map<string, unknown>();
    if (versoes.length > 0) {
      const { data: vs, error: vsErr } = await admin
        .from("followup_flow_versions")
        .select("id, graph")
        .eq("organization_id", orgId)
        .in("id", versoes);
      if (vsErr) throw falhaInterna(deps, vsErr);
      for (const v of vs ?? []) grafos.set(v.id as string, v.graph);
    }
    roteiro = {
      pointerId: id,
      encadeamentos: new Map(
        (ativos ?? []).map((r) => [
          r.id as string,
          { nome: r.name as string, proximos: proximosDoGrafo(grafos.get(r.active_version_id as string)) },
        ]),
      ),
    };
  }

  // O plano B da mensagem por IA só existe para canal que EXIGE modelo aprovado fora da janela: precisa da
  // regra da janela E de um catálogo aprovado para oferecer (#1729). A régua inteira mora em
  // `algumCanalExigeModeloForaDaJanela` — inclusive o #3109, canal social que fecha a janela sem catálogo.
  const { data: conexoes, error: conexoesErr } = await admin
    .from("channel_sessions")
    .select("id, provider")
    .eq("organization_id", orgId)
    .is("archived_at", null);
  if (conexoesErr) throw falhaInterna(deps, conexoesErr);
  const exigeModeloForaDaJanela = algumCanalExigeModeloForaDaJanela(
    (conexoes ?? []).map((c) => c.provider as string | null),
  );
  // Campo "Conexão" de Mensagem/Pergunta: só conexão DESTA organização, não
  // arquivada, que transporta mensagem (a mesma leitura, sem outra ida ao banco).
  if (automacao) {
    automacao = {
      ...automacao,
      conexoesDeMensagem: new Set(
        (conexoes ?? []).filter((c) => transportaMensagem(c.provider as string | null)).map((c) => String(c.id)),
      ),
    };
    // "Avisar atendente no WhatsApp": o que cada conexão citada (e só as daqui) consegue enviar.
    const conexoesDeAviso = new Map<string, ConexaoDoAviso>();
    for (const c of conexoes ?? []) {
      const provider = c.provider as string | null;
      const conexaoId = String(c.id);
      if (!referencias.conexoesDeAviso.includes(conexaoId) || !ehCanalDeWhatsapp(provider)) continue;
      const { data: linhas, error } = await modelosDaConexao<LinhaDeModeloDoCanal>(
        admin,
        "id, name, language, status, parameter_format, components",
        { organizationId: orgId, channelSessionId: conexaoId },
      );
      if (error) throw falhaInterna(deps, error);
      conexoesDeAviso.set(conexaoId, {
        aceitaTexto: modoDeCampanhaDoCanal(provider) === "text",
        modelos: modelosQueOFluxoEnvia(linhas),
      });
    }
    automacao = { ...automacao, conexoesDeAviso };
  }
  // O gatilho entra só pelos AVISOS (`avisosDoGatilho`): nenhuma recusa depende dele, e um `trigger_config`
  // que não parseia não pode travar a publicação de um grafo válido — vira ausência, "nada a avisar".
  const gatilho = triggerConfigSchema.safeParse(pointer.trigger_config);
  // Lote 6: a espera "até a data de um campo" cita a chave de um campo de data;
  // só os funis DESTA organização dizem se ele existe.
  let camposDeData: Set<string> | undefined;
  if (graph.nodes.some((n) => n.type === "wait" && n.config.mode === "until_date_field")) {
    const { data: funis, error: funisErr } = await admin
      .from("crm_pipelines")
      .select("settings")
      .eq("organization_id", orgId);
    if (funisErr) throw falhaInterna(deps, funisErr);
    camposDeData = new Set(
      (funis ?? []).flatMap((f) =>
        camposDeDataDoNegocio((f as { settings?: Record<string, unknown> | null }).settings ?? null).map((c) => c.key),
      ),
    );
  }
  const validation = validateFlowForPublish(graph, {
    etapas: citadas.etapas,
    surface,
    roteiro,
    exigeModeloForaDaJanela,
    automacao,
    modelos: modelos.modelos,
    ...(camposDeData ? { camposDeData } : {}),
    ...(gatilho.success ? { trigger: gatilho.data } : {}),
  });
  if (!validation.ok) {
    throw recusa(deps, 422, "validation_failed", t("Fluxo reprovado na validação de publish."), {
      // `t()` degrada para o português quando a frase não tem tradução.
      errors: validation.errors.map((e) => ({ ...e, message: t(e.message) })),
    });
  }

  const result = await publicar(admin, {
    orgId,
    pointerId: id,
    graph,
    createdBy: deps.responsavel,
  });
  if (!result.ok) {
    if (result.code === "pointer_not_found") throw naoEncontrado(deps);
    throw falhaInterna(deps, result.message);
  }

  const { data: updatedPointer, error: reloadErr } = await admin
    .from("followup_flow_pointers")
    .select("id, status, active_version_id, updated_at")
    .eq("id", id)
    .eq("organization_id", orgId)
    .single();
  if (reloadErr || !updatedPointer) throw falhaInterna(deps, reloadErr ?? "followup_flow_reload_failed");

  auditar(deps, "followup_flow.published", id, { version_id: result.version_id });
  // Os avisos viajam com o sucesso: publicar é o momento em que a pessoa está olhando.
  return { ...updatedPointer, avisos: validation.warnings ?? [] };
}
