import { requireSupportWrite } from "@/lib/impersonate/support";
/**
 * GET   /api/v1/ai/agents/:id/versions/:vid  — fetch (manager+).
 * PATCH /api/v1/ai/agents/:id/versions/:vid  — edit (admin) — apenas se status='draft'.
 *
 * Spec 10 §4.4. Versões published/superseded/archived são imutáveis (409).
 *
 * Auth: sessão OU token `dsk_…` (`lib/api/auth-dual-admin.ts`): o MESMO piso de papel da sessão,
 * `mcp:read` para ler e `mcp:write` para escrever; organização da sessão/da linha do token, nunca do body.
 */
import { randomUUID } from "node:crypto";
import { type NextRequest } from "next/server";

import { ok, fail } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import { atorDoAudit, autorizarAdministracao, traducaoDe } from "@/lib/api/auth-dual-admin";
import { createAdminClient } from "@/lib/supabase/admin";
import { avisaRascunhoPorAplicativo } from "@/lib/ai/agents/aviso-de-rascunho-por-aplicativo";
import { versionPatchSchema } from "@/lib/ai/agents/validation";
import { codigoDoEscopo, mensagemDoEscopo, validarEscopoDaVersao } from "@/lib/ai/agents/escopo";
import { recusaDaVersao } from "@/lib/ai/agents/provedor-permitido";
import { modelosDaInstalacao } from "@/lib/ai/modelos-da-instalacao-leitura";

export const dynamic = "force-dynamic";

const VERSION_COLUMNS =
  "id, organization_id, agent_id, version_number, system_prompt, provider, model, credential_id, tool_ids, trigger_config, channel_session_id, max_steps, token_budget, cost_budget_cents, history_message_window, history_token_window, handoff_keywords, handoff_tool_enabled, handoff_legal_enabled, document_reading_enabled, proposal_ai_draft_enabled, cases_enabled, split_messages, split_max_chars, followup, voz_enabled, voz_quando, operator_enabled, operator_model, operator_tool_ids, status, published_at, superseded_at, created_at, created_by,pipeline_ids,knowledge_source_ids,provisioning_origin,inbound_debounce_ms,reply_min_interval_ms";

const UUID_RX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type Ctx = { params: Promise<{ id: string; vid: string }> };

export async function GET(req: NextRequest, ctx: Ctx): Promise<Response> {
  const requestId = randomUUID();
  const { id, vid } = await ctx.params;
  if (!UUID_RX.test(id) || !UUID_RX.test(vid)) {
    return fail("invalid_request", "ids inválidos.", 400, { requestId });
  }

  const authz = await autorizarAdministracao(req, {
    requestId,
    resource: "ai_agents",
    role: "manager",
    escrita: false,
    // Configuração do agente: `config:*` (upstream, #2194) OU `mcp:*` (tokens Hiperbold), token admin.
    configuracao: true,
    tokenRole: "admin",
  });
  if (!authz.ok) return authz.response;
  const t = traducaoDe(authz);

  const supabase = authz.supabase;
  const { data, error } = await supabase
    .from("ai_agent_versions")
    .select(VERSION_COLUMNS)
    .eq("organization_id", authz.organizationId)
    .eq("agent_id", id)
    .eq("id", vid)
    .maybeSingle();

  if (error) return fail("internal_error", "Erro ao buscar version.", 500, { requestId });
  if (!data) return fail("not_found", t("Version não encontrada."), 404, { requestId });
  return ok(data, { requestId });
}

export async function PATCH(req: NextRequest, ctx: Ctx): Promise<Response> {
  const supportDenied = await requireSupportWrite();
  if (supportDenied) return supportDenied;

  const requestId = randomUUID();
  const { id, vid } = await ctx.params;
  if (!UUID_RX.test(id) || !UUID_RX.test(vid)) {
    return fail("invalid_request", "ids inválidos.", 400, { requestId });
  }

  const authz = await autorizarAdministracao(req, {
    requestId,
    resource: "ai_agents",
    role: "admin",
    escrita: true,
    // Configuração do agente: `config:*` (upstream, #2194) OU `mcp:*` (tokens Hiperbold), token admin.
    configuracao: true,
    tokenRole: "admin",
  });
  if (!authz.ok) return authz.response;
  const t = traducaoDe(authz);

  let raw: unknown;
  try {
    raw = await req.json();
  } catch {
    return fail("invalid_request", t("Body JSON inválido."), 400, { requestId });
  }
  const parsed = versionPatchSchema.safeParse(raw);
  if (!parsed.success) {
    return fail("validation_failed", t("Campos inválidos."), 422, {
      requestId,
      details: parsed.error.flatten(),
    });
  }
  const patch = parsed.data;
  if (Object.keys(patch).length === 0) {
    return fail("invalid_request", "Body vazio.", 400, { requestId });
  }

  const admin = createAdminClient();
  const { data: existing } = await admin
    .from("ai_agent_versions")
    .select("id, status, agent_id, organization_id, followup, provider, model, credential_id")
    .eq("id", vid)
    .eq("organization_id", authz.organizationId)
    .eq("agent_id", id)
    .maybeSingle();

  if (!existing) return fail("not_found", t("Version não encontrada."), 404, { requestId });
  if (existing.status !== "draft") {
    return fail("version_immutable", t("Apenas versões 'draft' podem ser editadas."), 409, {
      requestId,
      details: { current_status: existing.status },
    });
  }

  // Escopo ANTES do provedor permitido: referência de outra organização recebe a resposta de "não
  // existe" (a mesma do id inexistente), e o provedor desligado na instalação o código próprio
  // (`provedor_desligado`), como no PUT de `/ai/providers`.
  const escopo = await validarEscopoDaVersao(admin, authz.organizationId, {
    provider: patch.provider,
    credential_id: patch.credential_id,
    channel_session_id: patch.channel_session_id,
    pipeline_ids: patch.pipeline_ids,
    knowledge_source_ids: patch.knowledge_source_ids,
  });
  if (!escopo.ok) {
    return fail(codigoDoEscopo(escopo), mensagemDoEscopo(escopo), 422, { requestId });
  }

  // Provedor e modelo PERMITIDOS: só quando o pedido mexe num dos três campos (editar outra coisa de
  // uma versão antiga não pode ficar travado). Vale o par RESULTANTE: o que o pedido traz sobre o que
  // a linha já tem. Mesmos códigos do criar/publicar (lib/ai/agents/provedor-permitido.ts).
  if (
    patch.provider !== undefined ||
    patch.model !== undefined ||
    patch.credential_id !== undefined
  ) {
    const recusa = await recusaDaVersao(
      admin,
      authz.organizationId,
      {
        provider: patch.provider ?? (existing.provider as string),
        model: patch.model ?? (existing.model as string),
        credential_id:
          patch.credential_id !== undefined
            ? patch.credential_id
            : ((existing.credential_id as string | null) ?? null),
      },
      await modelosDaInstalacao(),
    );
    if (recusa) return fail(recusa.code, recusa.message, 422, { requestId });
  }

  const update: Record<string, unknown> = {};
  if (patch.system_prompt !== undefined) update.system_prompt = patch.system_prompt;
  if (patch.provider !== undefined) update.provider = patch.provider;
  if (patch.model !== undefined) update.model = patch.model;
  if (patch.credential_id !== undefined) update.credential_id = patch.credential_id;
  if (patch.tool_ids !== undefined) update.tool_ids = patch.tool_ids;
  if (patch.trigger_config !== undefined) update.trigger_config = patch.trigger_config;
  if (patch.channel_session_id !== undefined) update.channel_session_id = patch.channel_session_id;
  if (patch.max_steps !== undefined) update.max_steps = patch.max_steps;
  if (patch.token_budget !== undefined) update.token_budget = patch.token_budget;
  if (patch.cost_budget_cents !== undefined) update.cost_budget_cents = patch.cost_budget_cents;
  if (patch.history_message_window !== undefined)
    update.history_message_window = patch.history_message_window;
  if (patch.history_token_window !== undefined)
    update.history_token_window = patch.history_token_window;
  if (patch.handoff_keywords !== undefined) update.handoff_keywords = patch.handoff_keywords;
  if (patch.handoff_tool_enabled !== undefined)
    update.handoff_tool_enabled = patch.handoff_tool_enabled;
  if (patch.handoff_legal_enabled !== undefined)
    update.handoff_legal_enabled = patch.handoff_legal_enabled;
  if (patch.document_reading_enabled !== undefined)
    update.document_reading_enabled = patch.document_reading_enabled;
  if (patch.proposal_ai_draft_enabled !== undefined)
    update.proposal_ai_draft_enabled = patch.proposal_ai_draft_enabled;
  if (patch.cases_enabled !== undefined) update.cases_enabled = patch.cases_enabled;
  if (patch.split_messages !== undefined) update.split_messages = patch.split_messages;
  if (patch.split_max_chars !== undefined) update.split_max_chars = patch.split_max_chars;
  if (patch.inbound_debounce_ms !== undefined) update.inbound_debounce_ms = patch.inbound_debounce_ms;
  if (patch.reply_min_interval_ms !== undefined) update.reply_min_interval_ms = patch.reply_min_interval_ms;
  // Os dois escopos da versão entravam só no schema, não neste objeto: o PATCH
  // respondia 200 com a lista antiga e o agente seguia sem o funil ou sem o
  // material. Integrações por token chegam aqui; a tela usa
  // `saveAgentDraftAction`, que já gravava.
  // Criar uma versão nova gravava (`lib/ai/agents/create-draft.ts`); editar,
  // não.
  if (patch.pipeline_ids !== undefined) update.pipeline_ids = patch.pipeline_ids;
  if (patch.knowledge_source_ids !== undefined)
    update.knowledge_source_ids = patch.knowledge_source_ids;
  if (patch.followup !== undefined) {
    const existingFollowup =
      existing.followup !== null &&
      typeof existing.followup === "object" &&
      !Array.isArray(existing.followup)
        ? existing.followup
        : {};
    update.followup = { ...existingFollowup, ...patch.followup };
  }
  if (patch.voz_enabled !== undefined) update.voz_enabled = patch.voz_enabled;
  if (patch.voz_quando !== undefined) update.voz_quando = patch.voz_quando;

  const { data, error } = await admin
    .from("ai_agent_versions")
    .update(update)
    .eq("id", vid)
    .eq("organization_id", authz.organizationId)
    .select(VERSION_COLUMNS)
    .single();

  if (error || !data) {
    return fail("internal_error", "Erro ao atualizar version.", 500, { requestId });
  }

  void audit({
    action: "ai_agent.version_updated",
    ...atorDoAudit(authz),
    organizationId: authz.organizationId,
    resourceType: "ai_agent_version",
    resourceId: vid,
    requestId,
    metadata: { agent_id: id, fields: Object.keys(update) },
  });
  // Rascunho regravado por chave de API ou aplicativo avisa na Central; pela sessão, não.
  void avisaRascunhoPorAplicativo(admin, {
    organizationId: authz.organizationId,
    agentId: id,
    porAplicativo: authz.via === "token",
  });

  return ok(data, { requestId });
}
