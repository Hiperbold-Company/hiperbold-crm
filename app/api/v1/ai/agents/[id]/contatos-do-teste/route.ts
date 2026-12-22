/**
 * GET /api/v1/ai/agents/:id/contatos-do-teste?q=<termo> (admin)
 *
 * A busca do seletor "Contato cadastrado" da aba Teste do agente. Mesma porta,
 * mesmo papel e mesmo escopo do próprio teste (`versions/:vid/test`): quem não
 * pode rodar o teste também não lista contatos por aqui.
 *
 * A régua da busca é a da lista de contatos (`consultaDeContatos`, a mesma da
 * contagem, do lote e da exportação), dentro de `buscarContatosParaOTeste`, que
 * acrescenta o que o teste exige: fora anonimizado, bloqueado, pessoal, grupo,
 * "sempre atendimento humano" e lápide de fusão — sem aviso, para não vazar que
 * existem. A organização vem da sessão, nunca da query; token de integração
 * recebe 403, como no próprio teste. O telefone sai MASCARADO no meio; o número
 * inteiro não é necessário para escolher o contato.
 *
 * Não cria a rota de contatos de novo: `GET /api/v1/contacts` devolve o
 * telefone inteiro e mostra anonimizado (com selo), o que esta tela não pode.
 */
import { randomUUID } from "node:crypto";
import { type NextRequest } from "next/server";

import { resolveAuthDual, tetoDeEscritaDoToken } from "@/lib/api/auth-dual";
import { ESCOPOS_DE_ESCRITA_DA_CONFIGURACAO } from "@/lib/api/auth-dual-admin";
import { ok, fail } from "@/lib/api/wrappers";
import { buscarContatosParaOTeste } from "@/lib/ai/agents/contato-do-teste";
import { createAdminClient } from "@/lib/supabase/admin";
import { traduzir } from "@/lib/i18n/dicionario";
import { logger } from "@/lib/logger";

export const dynamic = "force-dynamic";

const UUID_RX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type Ctx = { params: Promise<{ id: string }> };

export async function GET(req: NextRequest, ctx: Ctx): Promise<Response> {
  const requestId = randomUUID();
  const { id } = await ctx.params;
  if (!UUID_RX.test(id)) return fail("invalid_request", "ids inválidos.", 400, { requestId });

  const authz = await resolveAuthDual(req, {
    requestId,
    resource: "ai_agents",
    role: "admin",
    scope: ESCOPOS_DE_ESCRITA_DA_CONFIGURACAO,
    tokenRole: "admin",
  });
  if (!authz.ok) return authz.response;
  const t = (texto: string) => traduzir(texto, authz.idioma ?? "pt-BR");

  // O mesmo teto da rota irmã (`versions/:vid/test`): toda rota com
  // `resolveAuthDual` o aplica, mesmo que o token seja recusado logo abaixo.
  const teto = await tetoDeEscritaDoToken(authz, "ai_agents_test", requestId);
  if (teto) return teto;

  // Contato real só pela SESSÃO de um admin, como no próprio teste
  // (`versions/:vid/test`): um token de integração com `config:write` não
  // lista a base de clientes por esta porta (auditoria do item 99).
  if (authz.via === "token") {
    return fail(
      "forbidden",
      t("O teste com contato cadastrado só pode ser feito pela tela, por um administrador."),
      403,
      { requestId },
    );
  }

  // O agente do caminho tem de ser desta organização: a porta não lista
  // contatos em nome de um agente alheio.
  const { data: agente } = await createAdminClient()
    .from("ai_agents")
    .select("id")
    .eq("organization_id", authz.organizationId)
    .eq("id", id)
    .maybeSingle();
  if (!agente) return fail("not_found", t("Agente não encontrado."), 404, { requestId });

  const termo = (req.nextUrl.searchParams.get("q") ?? "").slice(0, 120);
  try {
    const contatos = await buscarContatosParaOTeste(
      authz.supabase,
      authz.organizationId,
      requestId,
      termo,
    );
    return ok(contatos, { requestId });
  } catch (err) {
    logger.error("[ai.test] busca de contatos do teste falhou", {
      request_id: requestId,
      organization_id: authz.organizationId,
      error: err instanceof Error ? err.message : String(err),
    });
    return fail("internal_error", t("Não foi possível buscar. Tente de novo."), 500, { requestId });
  }
}
