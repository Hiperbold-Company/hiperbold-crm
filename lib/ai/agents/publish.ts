/**
 * Publish wrapper around the SQL function fn_publish_ai_agent_version.
 * Spec 10 §4.5.
 *
 * Returns a discriminated result so the caller maps validation errors to 422
 * with a stable error code, and unknown errors to 500.
 */
import { chaveDePlataforma } from "@/lib/ai/runtime/agent";
import { modelosDaInstalacao } from "@/lib/ai/modelos-da-instalacao-leitura";
import { recusaDaChaveDaInstalacao } from "./provedor-permitido";
import { audit } from "@/lib/audit";
import type { SupabaseClient } from "@supabase/supabase-js";
import { COLUNAS_DO_CONTEUDO, type ConteudoDaVersao } from "./campos-da-versao";
import { impressaoDaVersao } from "./impressao-da-versao";
import { resolveAvisoDeRascunho } from "./aviso-de-rascunho-por-aplicativo";
import { RASCUNHO_MUDOU, VERSAO_NO_AR_MUDOU } from "./mesmo-rascunho";
import { PUBLISH_ERROR_CODES, type PublishErrorCode } from "./validation";

/**
 * Quem publicou (se houver). Os três caminhos HUMANOS de publicação passam o
 * actor/requestId; os caminhos automatizados (onboarding, primeira publicação,
 * proposta) publicam sem — e a auditoria da chave nova emite de todo jeito, com
 * ator nulo. Um registro sem ator é melhor que nenhum: a pergunta que ele
 * responde é "a chave mudou?", não "quem apertou o botão".
 */
export interface QuemPublicou {
  actorUserId?: string | null;
  actorApiTokenId?: string | null;
  requestId?: string | null;
}

export interface PublishOk {
  ok: true;
  agent_id: string;
  version_id: string;
  previous_version_id: string | null;
  published_at: string;
}

export interface PublishFail {
  ok: false;
  code: PublishErrorCode | "internal_error";
  message: string;
}

export type PublishResult = PublishOk | PublishFail;

interface PublishRow {
  agent_id: string;
  version_id: string;
  previous_version_id: string | null;
  published_at: string;
}

export async function publishAgentVersion(
  admin: SupabaseClient,
  params: {
    orgId: string;
    agentId: string;
    versionId: string;
    expectedProvenance?: "onboarding" | "legacy_reconciliation";
    quemPublicou?: QuemPublicou;
    /**
     * A impressão (`impressaoDaVersao`) do conteúdo que quem publica VIU. Presente: a linha de agora
     * tem de dar a mesma, senão nada é publicado (`rascunho_mudou`). Ausente (chave de API, MCP,
     * onboarding, proposta): publica como sempre. A tela sempre a envia.
     */
    impressaoVista?: string;
    /**
     * A versão que estava NO AR quando quem publica comparou (`null` = nenhuma). Mesma regra: se já
     * for outra, nada é publicado (`versao_no_ar_mudou`), porque a diferença vista era contra ela.
     */
    versaoNoArVista?: string | null;
  },
): Promise<PublishResult> {
  // Antes das leituras: nada lento pode ficar entre conferir o que foi visto e publicar.
  const modelos = await modelosDaInstalacao();
  const lerVersao = admin
    .from("ai_agent_versions")
    .select(
      params.impressaoVista === undefined
        ? "provider,model,credential_id,handoff_legal_enabled"
        : COLUNAS_DO_CONTEUDO,
    )
    .eq("organization_id", params.orgId)
    .eq("agent_id", params.agentId)
    .eq("id", params.versionId)
    .maybeSingle();
  const lerNoAr =
    params.versaoNoArVista === undefined
      ? null
      : admin
          .from("ai_agents")
          .select("published_version_id")
          .eq("organization_id", params.orgId)
          .eq("id", params.agentId)
          .maybeSingle();
  const [{ data, error: readError }, noAr] = await Promise.all([lerVersao, lerNoAr]);
  const version = data as unknown as
    | (ConteudoDaVersao & { provider: string; credential_id: string | null; handoff_legal_enabled?: boolean })
    | null;
  if (readError || !version)
    return { ok: false, code: "version_not_found", message: "version_not_found" };
  // Publica-se o que foi visto. Daqui até a RPC só há conta em memória: sobra a janela de
  // milissegundos entre esta leitura e a trava da linha em `fn_publish_ai_agent_version`, que só
  // fecha com a conferência dentro da própria função (migration).
  if (params.impressaoVista !== undefined && impressaoDaVersao(version) !== params.impressaoVista)
    return { ok: false, code: RASCUNHO_MUDOU, message: RASCUNHO_MUDOU };
  if (noAr) {
    if (noAr.error || !noAr.data)
      return { ok: false, code: "agent_not_found", message: "agent_not_found" };
    if ((noAr.data.published_version_id ?? null) !== params.versaoNoArVista)
      return { ok: false, code: VERSAO_NO_AR_MUDOU, message: VERSAO_NO_AR_MUDOU };
  }
  const platform = version.credential_id === null;
  if (platform && !chaveDePlataforma(version.provider))
    return { ok: false, code: "credential_missing", message: "credential_missing" };
  // Provedor e modelo que o plano não permite (ou a variante em lote) não vão ao ar, qualquer que
  // seja a porta: tela, API, MCP, onboarding ou proposta. As credenciais a SQL confere logo abaixo.
  const recusa = recusaDaChaveDaInstalacao(
    {
      provider: String(version.provider),
      model: String((version as { model?: unknown }).model ?? ""),
      credential_id: (version.credential_id as string | null) ?? null,
    },
    modelos,
  );
  if (recusa) return { ok: false, code: recusa.code, message: recusa.message };
  const { data: publicada, error } = await admin.rpc("fn_publish_ai_agent_version", {
    p_org_id: params.orgId,
    p_agent_id: params.agentId,
    p_version_id: params.versionId,
    ...(params.expectedProvenance ? { p_platform_credential_verified: platform, p_expected_provenance: params.expectedProvenance } : platform ? { p_platform_credential_verified: true } : {}),
  });

  if (error) {
    // Postgres P0001 with the reason as message.
    const raw = (error.message ?? "").trim();
    if (PUBLISH_ERROR_CODES.has(raw)) {
      return { ok: false, code: raw as PublishErrorCode, message: raw };
    }
    return { ok: false, code: "internal_error", message: raw || "publish_failed" };
  }

  const row = Array.isArray(publicada)
    ? (publicada[0] as PublishRow | undefined)
    : (publicada as PublishRow | null);
  if (!row) {
    return { ok: false, code: "internal_error", message: "no_row_returned" };
  }

  // #2156, seção 5 — um registro À PARTE do `ai_agent.published` que os
  // call sites já emitem: `ai_agent.legal_handoff_changed`, só quando a
  // publicação MUDA o valor da chave por assunto jurídico. Ponto único: os
  // três caminhos humanos (rota REST, salvar rascunho, reverter) e os
  // automatizados passam por aqui.
  void audarMudancaDeChaveJuridica(admin, {
    orgId: params.orgId,
    agentId: params.agentId,
    versionId: row.version_id,
    previousVersionId: row.previous_version_id,
    enabled: version.handoff_legal_enabled ?? true,
    quemPublicou: params.quemPublicou,
  });

  await resolveAvisoDeRascunho(admin, {
    organizationId: params.orgId,
    agentId: params.agentId,
    versionId: row.version_id,
  });

  return {
    ok: true,
    agent_id: row.agent_id,
    version_id: row.version_id,
    previous_version_id: row.previous_version_id,
    published_at: row.published_at,
  };
}

/**
 * `ai_agent.legal_handoff_changed` — o registro À PARTE de `ai_agent.published`
 * que marca, sozinho, que a chave por ASSUNTO JURÍDICO do agente mudou
 * (#2156, seção 5 do desenho do mantenedor).
 *
 * Regras:
 * - emite SÓ quando a publicação muda o valor em relação à versão publicada
 *   anterior (mesmo valor → silêncio: publicar um rascunho que não mexeu na
 *   chave não é mudança de chave);
 * - SEM versão publicada anterior a referência é o PADRÃO da coluna
 *   (`true`, ligado) — assim o primeiro publish de um agente que já nasce com
 *   a chave desligada também audita, com `previous_version_id: null`;
 * - fire-and-forget, como os demais registros desta base: falha de auditoria
 *   nunca derruba a publicação que já aconteceu.
 */
export async function audarMudancaDeChaveJuridica(
  admin: SupabaseClient,
  params: {
    orgId: string;
    agentId: string;
    versionId: string;
    previousVersionId: string | null;
    enabled: boolean;
    quemPublicou?: QuemPublicou;
  },
): Promise<void> {
  let anterior = true; // padrão da coluna: ligado
  if (params.previousVersionId) {
    const { data } = await admin
      .from("ai_agent_versions")
      .select("handoff_legal_enabled")
      .eq("organization_id", params.orgId)
      .eq("id", params.previousVersionId)
      .maybeSingle();
    if (typeof data?.handoff_legal_enabled === "boolean") anterior = data.handoff_legal_enabled;
  }

  if (params.enabled === anterior) return;

  await audit({
    action: "ai_agent.legal_handoff_changed",
    actorUserId: params.quemPublicou?.actorUserId ?? null,
    actorApiTokenId: params.quemPublicou?.actorApiTokenId ?? null,
    organizationId: params.orgId,
    resourceType: "ai_agent",
    resourceId: params.agentId,
    requestId: params.quemPublicou?.requestId ?? null,
    metadata: {
      version_id: params.versionId,
      previous_version_id: params.previousVersionId,
      enabled: params.enabled,
    },
  });
}
