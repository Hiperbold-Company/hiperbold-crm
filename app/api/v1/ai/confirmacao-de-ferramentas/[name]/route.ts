/**
 * PUT /api/v1/ai/confirmacao-de-ferramentas/[name]   body: { pede_confirmacao: boolean }
 *
 * Marca ou desmarca uma ferramenta de escrita para pedir confirmação humana (Leva 4, migration
 * 1049). Marcada, a chamada do agente vira pendente em IA › Sugestões em vez de executar.
 *
 * Só ferramenta que `podePedirConfirmacao` aceita (escrita do catálogo que o agente monta, fora
 * agenda, harness e administração): qualquer outro nome é 404. Mesmo papel da chave das Ações
 * (manager). Idempotente: marcar o que já está marcado responde 200 sem auditar.
 * organization_id vem SEMPRE de requireRole — nunca do body nem da URL.
 */
import { randomUUID } from "node:crypto";
import { type NextRequest } from "next/server";
import { z } from "zod";

import { fail, ok } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import { requireRole } from "@/lib/auth/require-role";
import { podePedirConfirmacao } from "@/lib/ai/confirmacao/ferramentas";
import { ehTabelaAusente } from "@/lib/ai/confirmacao/pendentes";
import { requireSupportWrite } from "@/lib/impersonate/support";
import { createAdminClient } from "@/lib/supabase/admin";
import { traduzir } from "@/lib/i18n/dicionario";

export const dynamic = "force-dynamic";

const bodySchema = z.object({ pede_confirmacao: z.boolean() }).strict();

export async function PUT(req: NextRequest, ctx: { params: Promise<{ name: string }> }): Promise<Response> {
  const supportDenied = await requireSupportWrite();
  if (supportDenied) return supportDenied;

  const requestId = randomUUID();
  const authz = await requireRole("manager", { requestId, resource: "ai_tools_confirmacao" });
  if (!authz.ok) return authz.response;
  const t = (texto: string) => traduzir(texto, authz.user.idioma);
  const { user, org } = authz;

  const { name: bruto } = await ctx.params;
  let name: string;
  try {
    name = decodeURIComponent(bruto);
  } catch {
    return fail("not_found", t("Ferramenta não encontrada."), 404, { requestId });
  }
  if (!podePedirConfirmacao(name)) {
    return fail("not_found", t("Ferramenta não encontrada."), 404, { requestId });
  }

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
  const { pede_confirmacao } = parsed.data;

  const admin = createAdminClient();
  let mudou: boolean;
  if (pede_confirmacao) {
    const { error } = await admin
      .from("ai_tools_confirmacao")
      .insert({ organization_id: org.orgId, tool_name: name, marcada_por: user.id });
    if (error && error.code !== "23505") {
      return falhaDaChave(error, t, requestId);
    }
    mudou = !error;
  } else {
    const { data: apagadas, error } = await admin
      .from("ai_tools_confirmacao")
      .delete()
      .eq("organization_id", org.orgId)
      .eq("tool_name", name)
      .select("tool_name");
    if (error) return falhaDaChave(error, t, requestId);
    mudou = (apagadas?.length ?? 0) > 0;
  }

  if (mudou) {
    await audit({
      action: pede_confirmacao ? "ai.tool_confirmation_enabled" : "ai.tool_confirmation_disabled",
      actorUserId: user.id,
      organizationId: org.orgId,
      resourceType: "ai_tools_confirmacao",
      // A chave é (organization_id, tool_name), sem UUID: o nome vai no metadata.
      resourceId: null,
      requestId,
      metadata: { tool_name: name, pede_confirmacao },
    });
  }

  return ok({ name, pede_confirmacao }, { requestId });
}

function falhaDaChave(erro: { code?: string | null }, t: (s: string) => string, requestId: string): Response {
  if (ehTabelaAusente(erro)) {
    return fail(
      "state_conflict",
      t("Esta instalação ainda não tem a confirmação nas ferramentas. Atualize o sistema para usar."),
      409,
      { requestId },
    );
  }
  return fail("internal_error", t("Erro ao salvar a confirmação da ferramenta."), 500, { requestId });
}
