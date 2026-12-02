import { requireSupportWrite } from "@/lib/impersonate/support";
/**
 * POST /api/v1/ai/voz/preview-realtime — toca uma frase curta com uma das vozes
 * da LIGAÇÃO (OpenAI, `AGENT_VOICE_OPTIONS`) para a aba Voz do agente, antes de
 * salvar. Devolve o áudio inline (base64) e não persiste nada.
 *
 * O MESMO molde da prévia do ElevenLabs (`../preview/route.ts`): guarda de
 * suporte, papel manager, rate limit no MESMO balde por organização, orçamento
 * de IA da organização (`aplicarOrcamento`) antes e custo (`registrarCustoDeVoz`)
 * depois. Diferenças, de propósito:
 * - a voz é uma da lista FECHADA (`agentVoiceSchema`), nunca texto livre, e a
 *   frase é fixa, traduzida pelo idioma de quem pede — sem texto do usuário;
 * - a chave tem de ser uma credencial OpenAI DA ORGANIZAÇÃO. O resolvedor cai
 *   na chave da instalação pela OpenRouter quando a organização não tem a sua,
 *   e essa chave não fala com o endpoint de síntese da OpenAI: aqui é recusa
 *   clara (422), nunca uma chamada com a chave errada.
 *
 * A síntese sai pelo endpoint de voz da OpenAI, não pela sessão Realtime da
 * ligação: a voz pode soar um pouco diferente na ligação (a tela avisa).
 */
import { randomUUID } from "node:crypto";
import { type NextRequest } from "next/server";
import { z } from "zod";

import { fail, ok } from "@/lib/api/wrappers";
import { requireRole } from "@/lib/auth/require-role";
import { createAdminClient } from "@/lib/supabase/admin";
import { checkRateLimit } from "@/lib/ai/dispatcher/rate-limit";
import { getRequestPool } from "@/lib/agent-engine/db/request-pool";
import { loadEnv } from "@/lib/agent-engine/env";
import { LlmNotConfiguredError, resolveOrgLlmConfig } from "@/lib/agent-engine/edge/llm/credentials";
import {
  aplicarOrcamento,
  LlmBudgetExceededError,
  llmEdgeConfigFromEnv,
} from "@/lib/agent-engine/edge/llm/run-model-call";
import { registrarCustoDeVoz } from "@/lib/agent-engine/edge/crm/send-voice";
import { chaveDeOrcamentoDaInstalacao } from "@/lib/instalacao/comportamento";
import { agentVoiceSchema } from "@/lib/ai/guardrails-schema";
import { MODELO_DA_PREVIA_OPENAI, sintetizarVozOpenAi } from "@/lib/ai/voz/sintetizar-openai";
import { ErroDoProvedorDeVoz } from "@/lib/ai/voz/erro-do-provedor";
import {
  chaveDoLimiteDaPrevia,
  JANELA_DAS_PREVIAS_SEGUNDOS,
  TETO_DE_PREVIAS_POR_ORGANIZACAO,
} from "@/lib/ai/voz/limite-da-previa";
import { traduzir } from "@/lib/i18n/dicionario";

export const dynamic = "force-dynamic";

const FRASE_DA_PREVIA = "Olá! Esta é uma prévia de como o seu agente vai soar na ligação.";

const corpo = z.object({ voice: agentVoiceSchema }).strict();

export async function POST(req: NextRequest): Promise<Response> {
  const supportDenied = await requireSupportWrite();
  if (supportDenied) return supportDenied;

  const requestId = randomUUID();
  const authz = await requireRole("manager", { requestId, resource: "ai_providers" });
  if (!authz.ok) return authz.response;
  const t = (texto: string) => traduzir(texto, authz.user.idioma);
  const { org } = authz;

  const parsed = corpo.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return fail("invalid_body", t("corpo inválido"), 422, { requestId, details: parsed.error.issues });
  }

  const limite = await checkRateLimit(
    chaveDoLimiteDaPrevia(org.orgId),
    TETO_DE_PREVIAS_POR_ORGANIZACAO,
    JANELA_DAS_PREVIAS_SEGUNDOS,
  );
  if (!limite.allowed) {
    return fail(
      "rate_limited",
      t("Muitas prévias em sequência. Espere um minuto e tente de novo."),
      429,
      { requestId, headers: { "Retry-After": String(JANELA_DAS_PREVIAS_SEGUNDOS) } },
    );
  }

  const semCredencial = () =>
    fail(
      "credential_required",
      t("Cadastre e valide uma chave da OpenAI em Agente de IA → Credenciais antes de ouvir a voz."),
      422,
      { requestId },
    );

  let apiKey: string;
  try {
    const cfg = llmEdgeConfigFromEnv(loadEnv());
    const pool = getRequestPool();
    const openai = await resolveOrgLlmConfig(pool, cfg, org.orgId, { provider: "openai" });
    // Só a credencial da própria organização serve (ver o cabeçalho): checado
    // ANTES do orçamento, para a recusa não depender do teto.
    if (openai.origemDaChave !== "credencial_da_organizacao" || openai.provider !== "openai") {
      return semCredencial();
    }
    await aplicarOrcamento({
      db: pool,
      organizationId: org.orgId,
      orcamentoDaConfig: openai.orcamento,
      orcamentoIndisponivelPorque: openai.orcamentoIndisponivelPorque,
      chave: chaveDeOrcamentoDaInstalacao(cfg.budgetEnforcement ?? "on"),
      origemDaChave: openai.origemDaChave,
      purpose: "sintese_de_voz",
      provider: "openai",
      model: MODELO_DA_PREVIA_OPENAI,
      origem: "fixo_do_produto",
      input: { tenantId: org.orgId, leadId: null, jobId: null, agentId: null },
    });
    apiKey = openai.apiKey;
  } catch (err) {
    if (err instanceof LlmNotConfiguredError) return semCredencial();
    if (err instanceof LlmBudgetExceededError) {
      return fail(
        "budget_exceeded",
        t("O limite de segurança de IA desta empresa foi atingido, então a prévia não foi gerada. Fale com o suporte."),
        402,
        { requestId },
      );
    }
    return fail("internal_error", t("Falha ao ler a credencial da OpenAI."), 500, { requestId });
  }

  try {
    const { audio, mimeType, caracteres } = await sintetizarVozOpenAi({
      apiKey,
      voz: parsed.data.voice,
      texto: t(FRASE_DA_PREVIA),
    });
    registrarCustoDeVoz({
      supabase: createAdminClient(),
      organizationId: org.orgId,
      jobId: null,
      caracteres,
      modelId: MODELO_DA_PREVIA_OPENAI,
      provider: "openai",
    });
    return ok({ audioBase64: audio.toString("base64"), mimeType }, { requestId });
  } catch (err) {
    const status = err instanceof ErroDoProvedorDeVoz ? err.status : null;
    return fail("synthesis_failed", t("Não consegui gerar a prévia agora. Tente de novo."), 502, {
      requestId,
      details: { statusDoProvedor: status },
    });
  }
}
