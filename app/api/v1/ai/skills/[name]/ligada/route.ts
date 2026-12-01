import { requireSupportWrite } from "@/lib/impersonate/support";
/**
 * PUT /api/v1/ai/skills/[name]/ligada   body: { ligada: boolean }
 *
 * Chave liga/desliga da tela Ações da IA (redesign v49, migration 1043). Desligar grava o
 * nome em `ai_skills_desligadas`: `loadSkills` deixa de carregar a skill (da organização
 * OU de plataforma, por nome) para todo agente da organização. Não desinstala, não apaga
 * versão nem ponteiro, não mexe no texto. Ligar apaga a linha.
 *
 * Mesmo papel de instalar/desinstalar/editar (manager). Idempotente: desligar o que já está
 * desligado (ou ligar o que já está ligado) responde 200 sem auditar — não houve efeito.
 * organization_id vem SEMPRE de requireRole — nunca do body nem da URL.
 */
import { randomUUID } from "node:crypto";
import { type NextRequest } from "next/server";
import { z } from "zod";

import { fail, ok } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import { requireRole } from "@/lib/auth/require-role";
import { createAdminClient } from "@/lib/supabase/admin";
import { traduzir } from "@/lib/i18n/dicionario";

export const dynamic = "force-dynamic";

const nameSchema = z.string().min(1).max(120);
const bodySchema = z.object({ ligada: z.boolean() }).strict();

export async function PUT(
  req: NextRequest,
  ctx: { params: Promise<{ name: string }> },
): Promise<Response> {
  const supportDenied = await requireSupportWrite();
  if (supportDenied) return supportDenied;

  const requestId = randomUUID();
  const authz = await requireRole("manager", { requestId, resource: "ai_skills" });
  if (!authz.ok) return authz.response;
  const t = (texto: string) => traduzir(texto, authz.user.idioma);
  const { user: authUser, org } = authz;

  const { name: rawName } = await ctx.params;
  // Mesmo padrão das rotas irmãs; `%` solto (`%E0%A4%A`) faz o decode lançar
  // URIError, que sem isto virava 500.
  let nomeDecodificado: string;
  try {
    nomeDecodificado = decodeURIComponent(rawName);
  } catch {
    return fail("invalid_request", t("Nome de skill inválido."), 400, { requestId });
  }
  const nameParsed = nameSchema.safeParse(nomeDecodificado);
  if (!nameParsed.success) {
    return fail("validation_failed", t("Nome de skill inválido."), 422, { requestId });
  }
  const name = nameParsed.data;

  let rawBody: unknown;
  try {
    rawBody = await req.json();
  } catch {
    return fail("invalid_request", t("Body JSON inválido."), 400, { requestId });
  }
  const parsed = bodySchema.safeParse(rawBody);
  if (!parsed.success) {
    return fail("validation_failed", t("Campos inválidos."), 422, { requestId });
  }
  const { ligada } = parsed.data;

  const admin = createAdminClient();

  // A skill tem de existir para ESTA organização: cópia da org ou skill de plataforma (que
  // roda por fallback mesmo sem instalar). Nome de outra org não passa daqui.
  const { data: ponteiros, error: erroPonteiro } = await admin
    .from("skill_pointers")
    .select("name")
    .eq("name", name)
    .or(`organization_id.eq.${org.orgId},organization_id.is.null`)
    .limit(1);
  if (erroPonteiro) {
    return fail("internal_error", t("Erro ao ligar ou desligar a ação."), 500, { requestId });
  }
  if (!ponteiros || ponteiros.length === 0) {
    return fail("not_found", t("Ação não encontrada nesta organização."), 404, { requestId });
  }

  let mudou: boolean;
  if (ligada) {
    const { data: apagadas, error } = await admin
      .from("ai_skills_desligadas")
      .delete()
      .eq("organization_id", org.orgId)
      .eq("skill_name", name)
      .select("skill_name");
    if (error) {
      return fail("internal_error", t("Erro ao ligar ou desligar a ação."), 500, { requestId });
    }
    mudou = (apagadas?.length ?? 0) > 0;
  } else {
    const { error } = await admin
      .from("ai_skills_desligadas")
      .insert({ organization_id: org.orgId, skill_name: name, desligada_por: authUser.id });
    if (error && error.code !== "23505") {
      return fail("internal_error", t("Erro ao ligar ou desligar a ação."), 500, { requestId });
    }
    mudou = !error;
  }

  if (mudou) {
    await audit({
      action: ligada ? "ai.skill_enabled" : "ai.skill_disabled",
      actorUserId: authUser.id,
      organizationId: org.orgId,
      resourceType: "ai_skills_desligadas",
      // A chave é (organization_id, skill_name), sem UUID: o nome vai no metadata.
      resourceId: null,
      requestId,
      metadata: { name, ligada },
    });
  }

  return ok({ name, ligada }, { requestId });
}
