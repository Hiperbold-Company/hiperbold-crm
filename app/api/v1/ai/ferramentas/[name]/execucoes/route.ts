/**
 * GET /api/v1/ai/ferramentas/[name]/execucoes — as últimas execuções de uma ferramenta da IA
 * (Leva 4, migration 1050; conversa pela 1073) para o painel da tela IA › Ações: quando, qual
 * agente, o estado (ok, falhou, bloqueada) e a conversa com o nome de exibição do contato (só da
 * mesma organização). Nunca o texto do erro nem os argumentos da ferramenta.
 *
 * Mesmo papel da tela (manager). Só nome que a tela lista (`podeSerDesligada`); outro é 404.
 * organization_id vem SEMPRE de requireRole.
 */
import { randomUUID } from "node:crypto";
import { type NextRequest } from "next/server";

import { fail, ok } from "@/lib/api/wrappers";
import { requireRole } from "@/lib/auth/require-role";
import { podeSerDesligada } from "@/lib/ai/ferramentas/desligadas";
import { JANELA_DAS_ULTIMAS_EXECUCOES_DIAS, lerUltimasExecucoes } from "@/lib/ai/ferramentas/uso";
import { logger } from "@/lib/logger";
import { createAdminClient } from "@/lib/supabase/admin";
import { traduzir } from "@/lib/i18n/dicionario";

export const dynamic = "force-dynamic";

export async function GET(_req: NextRequest, ctx: { params: Promise<{ name: string }> }): Promise<Response> {
  const requestId = randomUUID();
  const authz = await requireRole("manager", { requestId, resource: "ai_tools_desligadas" });
  if (!authz.ok) return authz.response;
  const t = (texto: string) => traduzir(texto, authz.user.idioma);

  const { name: bruto } = await ctx.params;
  let name: string;
  try {
    name = decodeURIComponent(bruto);
  } catch {
    return fail("not_found", t("Ferramenta não encontrada."), 404, { requestId });
  }
  if (!podeSerDesligada(name)) {
    return fail("not_found", t("Ferramenta não encontrada."), 404, { requestId });
  }

  try {
    const execucoes = await lerUltimasExecucoes(createAdminClient(), authz.org.orgId, name);
    return ok({ name, execucoes, janela_dias: JANELA_DAS_ULTIMAS_EXECUCOES_DIAS }, { requestId });
  } catch (err) {
    logger.warn("[ai/ferramentas] não consegui ler as últimas execuções", {
      orgId: authz.org.orgId,
      erro: err instanceof Error ? err.message : String(err),
    });
    return fail("internal_error", t("Não foi possível carregar as últimas execuções."), 500, { requestId });
  }
}
