import { requireSupportWrite } from "@/lib/impersonate/support";
/**
 * GET   /api/v1/ai/voz — a voz da organização (voice_id/model_id + o que há
 *       disponível na credencial ElevenLabs) e PATCH para trocá-la.
 *
 * Fase 7 do plano de voz (docs/superpowers/plans/2026-10-29-voz-elevenlabs.md).
 * `voz_enabled`/`voz_quando` são POR VERSÃO do agente (editados no editor de
 * agente, como `split_messages`) — aqui mora só a escolha de QUAL voz, que é
 * da ORGANIZAÇÃO (um recurso contratado uma vez, não por agente), o mesmo
 * desenho de `organizations.settings.llm`.
 */
import { randomUUID } from "node:crypto";
import { type NextRequest } from "next/server";
import { z } from "zod";

import { fail, ok } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import { requireRole } from "@/lib/auth/require-role";
import { createAdminClient } from "@/lib/supabase/admin";
import { atualizarSettingDaOrganizacao } from "@/lib/organizations/atualizar-setting";
import { traduzir } from "@/lib/i18n/dicionario";
import { getRequestPool } from "@/lib/agent-engine/db/request-pool";
import { loadEnv } from "@/lib/agent-engine/env";
import { resolveOrgLlmConfig } from "@/lib/agent-engine/edge/llm/credentials";
import { llmEdgeConfigFromEnv } from "@/lib/agent-engine/edge/llm/run-model-call";
import {
  listarVozesDoProvedor,
  montarCatalogoDeVozes,
  type VozDoProvedor,
} from "@/lib/ai/voz/catalogo-do-provedor";
import { PADRAO_VOICE_ID } from "@/lib/ai/voz/voice-id";

export const dynamic = "force-dynamic";

interface VozSettings {
  voice_id?: string;
  model_id?: string;
}

export async function GET(): Promise<Response> {
  const requestId = randomUUID();
  const authz = await requireRole("manager", { requestId, resource: "ai_providers" });
  if (!authz.ok) return authz.response;
  const { org } = authz;

  const admin = createAdminClient();

  const [{ data: orgRow }, { data: credenciais }] = await Promise.all([
    admin.from("organizations").select("settings").eq("id", org.orgId).maybeSingle(),
    admin
      .from("ai_provider_credentials")
      .select("id, label, models_available, validated_at")
      .eq("organization_id", org.orgId)
      .eq("provider", "elevenlabs")
      .eq("is_active", true)
      .order("created_at", { ascending: false }),
  ]);

  const voz = ((orgRow?.settings as { voz?: VozSettings } | null)?.voz ?? {}) as VozSettings;

  // Vozes de TODAS as credenciais ElevenLabs ativas, sem duplicar — o
  // operador comum tem uma só, mas nada impede uma segunda (ex.: trocando de
  // conta). `models_available` já carrega os `voice_id` (gravados pelo
  // validador — `lib/ai/provider-validators.ts`), não nomes: é a LISTA DE
  // ONTEM, e continua sendo o piso quando a listagem ao vivo não responde.
  // Quando responde, o `catalogo` abaixo acrescenta nome e idioma.
  const vozesDisponiveis = [
    ...new Set((credenciais ?? []).flatMap((c) => c.models_available ?? [])),
  ];

  // ─── O CATÁLOGO AO VIVO, COM A LISTA DE HOJE COMO PISO ────────────────────
  //
  // `models_available` só tem id. O pedido do #4260 é ver nome e idioma — e,
  // principalmente, enxergar vozes que a validação da credencial nunca listou.
  // A chamada é externa e opcional: sem credencial validada, ou com a
  // ElevenLabs fora/lenta/sem permissão de listagem, `montarCatalogoDeVozes`
  // devolve exatamente a lista que a tela já mostrava e este GET continua 200.
  const temCredencial = (credenciais ?? []).some((c) => c.validated_at !== null);
  let catalogo: VozDoProvedor[] = vozesDisponiveis.map((id) => ({ id, nome: id, idioma: null }));
  let catalogoVeioDoProvedor = false;
  if (temCredencial) {
    let chave: string | null = null;
    try {
      const elevenlabs = await resolveOrgLlmConfig(
        getRequestPool(),
        llmEdgeConfigFromEnv(loadEnv()),
        org.orgId,
        { provider: "elevenlabs" },
      );
      chave = elevenlabs.apiKey;
    } catch {
      chave = null;
    }
    if (chave !== null) {
      const chaveParaBuscar = chave;
      const montado = await montarCatalogoDeVozes({
        idsDaCredencial: vozesDisponiveis,
        buscar: () => listarVozesDoProvedor(chaveParaBuscar),
      });
      catalogo = montado.catalogo;
      catalogoVeioDoProvedor = montado.veioDoProvedor;
    }
  }

  return ok(
    {
      voiceId: voz.voice_id ?? null,
      modelId: voz.model_id ?? null,
      vozesDisponiveis,
      catalogo,
      catalogoVeioDoProvedor,
      temCredencial,
    },
    { requestId },
  );
}

const corpoDoPatch = z.object({
  // Formato, não catálogo: um id fora da lista é válido (#4260, item 2). A
  // recusa por "não existe" é do provedor, no uso, e chega à tela com a
  // mensagem dele — ver `app/api/v1/ai/voz/preview/route.ts`.
  voice_id: z.string().trim().regex(PADRAO_VOICE_ID),
  model_id: z.string().trim().min(1).max(200).nullable().optional(),
});

export async function PATCH(req: NextRequest): Promise<Response> {
  const supportDenied = await requireSupportWrite();
  if (supportDenied) return supportDenied;

  const requestId = randomUUID();
  const authz = await requireRole("admin", { requestId, resource: "ai_providers" });
  if (!authz.ok) return authz.response;
  const t = (texto: string) => traduzir(texto, authz.user.idioma);
  const { user, org } = authz;

  const parsed = corpoDoPatch.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return fail("invalid_body", t("corpo inválido"), 422, { requestId, details: parsed.error.issues });
  }
  const corpo = parsed.data;

  const admin = createAdminClient();

  // Gravação ATÔMICA pela função do banco (`fn_atualizar_setting_da_organizacao`, que trava a linha):
  // só a chave da voz muda, e outro escritor de `settings` ao mesmo tempo (branding, security, llm)
  // não perde nada. Antes era ler-mesclar-gravar, e uma leitura que falhasse regravava `settings`
  // inteiro só com `{ voz }`.
  //
  // `model_id` AUSENTE do corpo preserva o que já estava salvo (a tela `CartaoDeVoz` manda só
  // `voice_id`): grava só `voz.voice_id`. Presente — inclusive `null`, o único jeito de limpá-lo —,
  // grava o objeto `voz` inteiro. A organização vem da sessão (`requireRole`), nunca do corpo.
  const gravou =
    corpo.model_id === undefined
      ? await atualizarSettingDaOrganizacao(admin, org.orgId, ["voz", "voice_id"], corpo.voice_id)
      : await atualizarSettingDaOrganizacao(admin, org.orgId, ["voz"], {
          voice_id: corpo.voice_id,
          ...(corpo.model_id ? { model_id: corpo.model_id } : {}),
        });

  if (!gravou.ok) {
    return fail("internal_error", t("Erro ao salvar a voz."), 500, { requestId });
  }

  void audit({
    action: "ai.voz_settings_updated",
    actorUserId: user.id,
    organizationId: org.orgId,
    resourceType: "organization",
    resourceId: org.orgId,
    requestId,
    metadata: { voice_id: corpo.voice_id, model_id: corpo.model_id ?? null },
  });

  return ok({ voiceId: corpo.voice_id, modelId: corpo.model_id ?? null }, { requestId });
}
