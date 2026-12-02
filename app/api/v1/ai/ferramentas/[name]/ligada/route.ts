/**
 * PUT /api/v1/ai/ferramentas/[name]/ligada   body: { ligada: boolean }
 *
 * Chave liga/desliga das ferramentas da IA na tela IA › Ações (Leva 4, migration 1050), espelho
 * da chave das skills (`/api/v1/ai/skills/[name]/ligada`). Desligar grava o nome em
 * `ai_tools_desligadas`: a ponte do turno deixa de montar a ferramenta para todo agente da
 * organização, sem mexer nos `tool_ids` das versões. Ligar apaga a linha.
 *
 * Desligar só vale para ferramenta que a tela lista (`podeSerDesligada`): qualquer outro nome é
 * 404. Ligar apaga a linha de QUALQUER nome — uma ferramenta que deixou de ser oferecida nunca
 * fica presa desligada.
 *
 * Mesmo papel da chave das skills (manager). Idempotente: desligar o que já está desligado (ou
 * ligar o que já está ligado) responde 200 sem auditar — não houve efeito.
 * organization_id vem SEMPRE de requireRole — nunca do body nem da URL.
 */
import { randomUUID } from "node:crypto";
import { type NextRequest } from "next/server";
import { z } from "zod";

import { fail, ok } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import { requireRole } from "@/lib/auth/require-role";
import { ehTabelaAusente } from "@/lib/ai/confirmacao/pendentes";
import { podeSerDesligada } from "@/lib/ai/ferramentas/desligadas";
import { requireSupportWrite } from "@/lib/impersonate/support";
import { createAdminClient } from "@/lib/supabase/admin";
import { traduzir } from "@/lib/i18n/dicionario";

export const dynamic = "force-dynamic";

const nameSchema = z.string().min(1).max(120);
const bodySchema = z.object({ ligada: z.boolean() }).strict();

export async function PUT(req: NextRequest, ctx: { params: Promise<{ name: string }> }): Promise<Response> {
  const supportDenied = await requireSupportWrite();
  if (supportDenied) return supportDenied;

  const requestId = randomUUID();
  const authz = await requireRole("manager", { requestId, resource: "ai_tools_desligadas" });
  if (!authz.ok) return authz.response;
  const t = (texto: string) => traduzir(texto, authz.user.idioma);
  const { user, org } = authz;

  const { name: bruto } = await ctx.params;
  let decodificado: string;
  try {
    decodificado = decodeURIComponent(bruto);
  } catch {
    return fail("not_found", t("Ferramenta não encontrada."), 404, { requestId });
  }
  const nameParsed = nameSchema.safeParse(decodificado);
  if (!nameParsed.success) {
    return fail("not_found", t("Ferramenta não encontrada."), 404, { requestId });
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

  if (!ligada && !podeSerDesligada(name)) {
    return fail("not_found", t("Ferramenta não encontrada."), 404, { requestId });
  }

  const admin = createAdminClient();
  let mudou: boolean;
  if (ligada) {
    const { data: apagadas, error } = await admin
      .from("ai_tools_desligadas")
      .delete()
      .eq("organization_id", org.orgId)
      .eq("tool_name", name)
      .select("tool_name");
    if (error) return falhaDaChave(error, t, requestId);
    mudou = (apagadas?.length ?? 0) > 0;
    if (!mudou && !podeSerDesligada(name)) {
      return fail("not_found", t("Ferramenta não encontrada."), 404, { requestId });
    }
  } else {
    const { error } = await admin
      .from("ai_tools_desligadas")
      .insert({ organization_id: org.orgId, tool_name: name, desligada_por: user.id });
    if (error && error.code !== "23505") return falhaDaChave(error, t, requestId);
    mudou = !error;
  }

  if (mudou) {
    await audit({
      action: ligada ? "ai.tool_enabled" : "ai.tool_disabled",
      actorUserId: user.id,
      organizationId: org.orgId,
      resourceType: "ai_tools_desligadas",
      // A chave é (organization_id, tool_name), sem UUID: o nome vai no metadata.
      resourceId: null,
      requestId,
      metadata: { tool_name: name, ligada },
    });
  }

  return ok({ name, ligada }, { requestId });
}

function falhaDaChave(erro: { code?: string | null }, t: (s: string) => string, requestId: string): Response {
  if (ehTabelaAusente(erro)) {
    return fail(
      "state_conflict",
      t("Esta instalação ainda não tem a chave das ferramentas. Atualize o sistema para usar."),
      409,
      { requestId },
    );
  }
  return fail("internal_error", t("Erro ao ligar ou desligar a ferramenta."), 500, { requestId });
}
