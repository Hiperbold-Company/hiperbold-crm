/**
 * GET /api/v1/conversations/[id]/ritmo-de-conversas-novas: o aviso de muitas
 * conversas novas no número que fala nesta conversa, ou `null`.
 *
 * Só leitura, para a faixa da Inbox: o envio não consulta esta rota. Falha ao ler
 * o ritmo responde `null`, porque um aviso não pode virar erro de tela.
 */
import { randomUUID } from "node:crypto";
import { type NextRequest } from "next/server";
import { z } from "zod";

import { fail, ok } from "@/lib/api/wrappers";
import { isServiceRoleConfigured } from "@/lib/audit";
import { requireRole } from "@/lib/auth/require-role";
import { traduzir } from "@/lib/i18n/dicionario";
import { ritmoDaConversa } from "@/lib/messaging/ritmo-de-conversas-novas";
import { createAdminClient } from "@/lib/supabase/admin";
import { createClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";

export async function GET(_req: NextRequest, ctx: { params: Promise<{ id: string }> }): Promise<Response> {
  const requestId = randomUUID();
  const authz = await requireRole("agent", { requestId, resource: "conversations" });
  if (!authz.ok) return authz.response;
  const t = (texto: string) => traduzir(texto, authz.user.idioma);
  const { id } = await ctx.params;
  if (!z.string().uuid().safeParse(id).success) {
    return fail("invalid_request", t("Conversa inválida."), 400, { requestId });
  }
  const organizationId = authz.org.orgId;

  // Quem pergunta precisa enxergar a conversa pela SESSÃO (RLS); só depois o admin
  // conta as conversas da conexão, que incluem as dos colegas.
  const { data: conversa } = await (await createClient())
    .from("conversations")
    .select("id")
    .eq("id", id)
    .eq("organization_id", organizationId)
    .maybeSingle();
  if (!conversa) return fail("not_found", t("Conversa não encontrada."), 404, { requestId });
  if (!isServiceRoleConfigured()) return ok(null, { requestId });

  try {
    return ok(await ritmoDaConversa(createAdminClient(), { organizationId, conversationId: id }), { requestId });
  } catch {
    return ok(null, { requestId });
  }
}
