/**
 * GET /api/v1/conversations/[id]/onde-responder — para onde ir quando a caixa
 * de resposta trava no modo "só a conexão própria" (QUEBRA 2, fase 0 de várias
 * conexões, 03/12/2026).
 *
 * O corretor com número próprio conectado recebe por transferência uma
 * conversa que ficou no número da SDR (o contato já tinha outra conversa no
 * número dele). A tela trava a caixa ANTES do envio, então a recusa do envio
 * (409 `conversa_em_numero_de_outro_atendente`, que aponta a conversa que
 * continua) nunca chegava a ser vista. Esta rota responde a mesma pergunta
 * antes do envio:
 *
 *  - `continua`: a conversa do mesmo contato no número de quem pergunta —
 *    `conversaQueContinua`, a mesma peça do 409 —, com o número dela;
 *  - `meu_numero`: sem conversa que continua, o número próprio para onde a
 *    conversa seguiria (`fn_numero_da_transferencia` com quem pergunta).
 *
 * Organização e usuário vêm da sessão (`requireRole`), nunca da query. Só
 * leitura: sem auditoria e sem guarda de suporte.
 */
import { randomUUID } from "node:crypto";
import { type NextRequest } from "next/server";
import { z } from "zod";

import { isServiceRoleConfigured } from "@/lib/audit";
import { fail, falhaInterna, ok } from "@/lib/api/wrappers";
import { requireRole } from "@/lib/auth/require-role";
import { conversaQueContinua, quadroDoNumero, vereditoDoNumero } from "@/lib/channels/numero-do-atendente";
import { modoDaOrganizacao } from "@/lib/inbox/opcoes-de-abertura";
import { traduzir } from "@/lib/i18n/dicionario";
import { createAdminClient } from "@/lib/supabase/admin";
import { createClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";

interface RouteCtx {
  params: Promise<{ id: string }>;
}

const idSchema = z.string().uuid();

export async function GET(_req: NextRequest, ctx: RouteCtx): Promise<Response> {
  const requestId = randomUUID();
  const { id: idBruto } = await ctx.params;

  const authz = await requireRole("agent", { requestId, resource: "conversations" });
  if (!authz.ok) return authz.response;
  const t = (texto: string) => traduzir(texto, authz.user.idioma);
  const orgId = authz.org.orgId; // fonte confiável (cookie validado), nunca a query
  const userId = authz.user.id;

  const parsed = idSchema.safeParse(idBruto);
  if (!parsed.success) {
    return fail("invalid_request", t("Conversa inválida."), 400, { requestId });
  }
  const id = parsed.data;

  // Quem pergunta precisa enxergar a conversa: a leitura é pelo cliente da
  // SESSÃO, com a RLS de sempre. Só depois o admin responde a regra.
  const supabase = await createClient();
  const { data: conversa, error: erroConversa } = await supabase
    .from("conversations")
    .select("id, channel_session_id, channel_sessions(provider)")
    .eq("id", id)
    .eq("organization_id", orgId)
    .maybeSingle();
  if (erroConversa) return falhaInterna("internal_error", erroConversa, { requestId });
  if (!conversa) return fail("not_found", t("Conversa não encontrada."), 404, { requestId });

  const nada = () => ok({ continua: null, meu_numero: null }, { requestId });

  // Só responde onde o 409 do envio responderia (auditoria, achado B1): modo
  // "Só a conexão própria" e o veredito do número recusando. Fora disso a rota
  // contaria, sem tentativa de envio, de uma conversa no número de quem
  // pergunta que a RLS pode esconder dele. Mesmas peças e mesmo cliente da
  // SESSÃO que `app/api/v1/messages/_handler.ts` usa. Leitura que falha
  // responde "nada a apontar": o envio segue barrado pelo servidor.
  // O embed vem como objeto em runtime (FK para uma linha) e como lista nos
  // tipos gerados; aceita os dois.
  const origem = conversa as unknown as {
    channel_session_id: string | null;
    channel_sessions: { provider: string | null } | Array<{ provider: string | null }> | null;
  };
  const sessaoDaOrigem = Array.isArray(origem.channel_sessions)
    ? origem.channel_sessions[0]
    : origem.channel_sessions;
  let modo: string;
  try {
    modo = await modoDaOrganizacao(supabase, orgId);
  } catch {
    return nada();
  }
  if (modo !== "own_only") return nada();
  const numero = await quadroDoNumero(supabase, {
    organizationId: orgId,
    channelSessionId: origem.channel_session_id ?? null,
    provider: sessaoDaOrigem?.provider ?? null,
    userId,
  });
  if (numero.leitura !== "ok" || vereditoDoNumero(numero.quadro).ok) return nada();

  if (!isServiceRoleConfigured()) return nada();

  // Admin: a conversa que continua pode estar com outra pessoa, e a RLS de
  // quem pergunta não a enxergaria. Toda leitura filtra a organização da sessão.
  const admin = createAdminClient();
  const continua = await conversaQueContinua(admin, { organizationId: orgId, conversationId: id, userId });
  if (continua) {
    return ok(
      {
        continua: {
          id: continua.id,
          nome: continua.nome,
          propria: continua.propria,
          channel_session_id: continua.channel_session_id,
        },
        meu_numero: null,
      },
      { requestId },
    );
  }

  const { data: numeroId, error: erroNumero } = await admin.rpc("fn_numero_da_transferencia", {
    p_organization_id: orgId,
    p_conversation_id: id,
    p_to_user_id: userId,
  });
  if (erroNumero) return falhaInterna("internal_error", erroNumero, { requestId });
  if (!numeroId) return nada();

  const { data: sessao, error: erroSessao } = await admin
    .from("channel_sessions")
    .select("id, display_name, phone_number")
    .eq("organization_id", orgId)
    .eq("id", numeroId as string)
    .maybeSingle();
  if (erroSessao) return falhaInterna("internal_error", erroSessao, { requestId });

  const linha = sessao as { id: string; display_name: string | null; phone_number: string | null } | null;
  return ok(
    {
      continua: null,
      meu_numero: {
        channel_session_id: numeroId as string,
        display_name: linha?.display_name ?? null,
        phone_number: linha?.phone_number ?? null,
      },
    },
    { requestId },
  );
}
