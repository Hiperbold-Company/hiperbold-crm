import { requireSupportWrite } from "@/lib/impersonate/support";
/**
 * PATCH  /api/v1/products/:id — muda o que veio, não encosta no resto. Sessão OU chave
 *        `dsk_…` com `role:manager`+ e `mcp:write` (02/12/2026); por CHAVE, `fotos` é
 *        recusado (403) — foto segue só pela tela.
 * DELETE /api/v1/products/:id — remove do catálogo. SÓ SESSÃO (`requireRole`): o caminho
 *        está em `public-paths` por causa do PATCH, e quem chega sem cookie leva 401 aqui.
 *
 * O id vai no PATH, não no corpo, e o DELETE confere que a linha existia ANTES
 * de auditar: sem isso, um DELETE barrado pela RLS devolveria sucesso e gravaria
 * auditoria de uma mutação que não aconteceu.
 */
import { randomUUID } from "node:crypto";
import { type NextRequest } from "next/server";

import { audit } from "@/lib/audit";
import { atorDoAudit, autorizarAdministracao, traducaoDe } from "@/lib/api/auth-dual-admin";
import { fail, ok } from "@/lib/api/wrappers";
import { requireRole } from "@/lib/auth/require-role";
import { apagarDoBucket } from "@/lib/catalogo/fotos-no-bucket";
import { guardarFotosPorUrl } from "@/lib/catalogo/fotos-por-url";
import { COLUNAS_DO_PRODUTO, produtoPatchSchema } from "@/lib/schemas/produtos";
import { createAdminClient } from "@/lib/supabase/admin";
import { createClient } from "@/lib/supabase/server";
import { traduzir } from "@/lib/i18n/dicionario";

export const dynamic = "force-dynamic";

export async function PATCH(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
): Promise<Response> {
  const supportDenied = await requireSupportWrite();
  if (supportDenied) return supportDenied;

  const requestId = randomUUID();
  // Sessão OU chave: o MESMO piso da tela (gerente); por chave, `mcp:write` e teto de escrita.
  const authz = await autorizarAdministracao(req, {
    requestId,
    resource: "catalog_products",
    role: "manager",
    escrita: true,
  });
  if (!authz.ok) return authz.response;
  const t = traducaoDe(authz);
  const orgId = authz.organizationId;
  const { id } = await params;

  const parsed = produtoPatchSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return fail("validation_failed", t("Dados inválidos."), 422, {
      requestId,
      details: parsed.error.flatten().fieldErrors as Record<string, unknown>,
    });
  }
  if (Object.keys(parsed.data).length === 0) {
    return fail("validation_failed", t("Nada para alterar."), 422, { requestId });
  }
  if (authz.via === "token" && parsed.data.fotos !== undefined) {
    return fail("forbidden", "API keys cannot send product photos.", 403, { requestId });
  }

  // `fotos` é URL de ENTRADA, não coluna: sai do corpo antes do update, igual ao
  // POST. O que entra na coluna são os caminhos dos arquivos baixados.
  const { fotos, ...campos } = parsed.data;

  const supabase = authz.supabase;

  /**
   * ─── PATCH com `fotos` SUBSTITUI o conjunto, não acrescenta ───────────────
   *
   * É o que quem integra espera ("estas são as fotos deste carro") e é o que a
   * planilha faz na releitura do arquivo: a lista nova vira a lista da linha, e
   * o arquivo que saiu do produto sai do bucket (senão o Storage acumula foto
   * que ninguém referencia, e a capa antiga continua assinável por URL).
   *
   * `fotos: []` limpa as fotos — lista vazia é uma instrução, não ausência; o
   * campo AUSENTE é o que diz "não encoste nas fotos" (é assim que o PATCH de
   * preço continua não tocando nelas).
   *
   * A linha é lida antes do download por duas razões: 404 cedo (sem baixar nem
   * guardar arquivo de um id que não é desta organização) e a lista ANTIGA, sem
   * a qual não há como apagar o que foi substituído.
   */
  let caminhos: string[] | undefined;
  let antigas: string[] = [];
  if (fotos !== undefined) {
    const { data: atual, error: erroDaLeitura } = await supabase
      .from("catalog_products")
      .select("id, fotos")
      .eq("organization_id", orgId)
      .eq("id", id)
      .maybeSingle();
    if (erroDaLeitura) return fail("internal_error", "Erro ao salvar o produto.", 500, { requestId });
    if (!atual) return fail("not_found", t("Produto não encontrado."), 404, { requestId });
    antigas = ((atual as { fotos: string[] | null }).fotos ?? []).slice();

    const guardadas = await guardarFotosPorUrl({ orgId: orgId, produtoId: id, urls: fotos, t });
    if (!guardadas.ok) {
      return fail("validation_failed", guardadas.motivo, 422, {
        requestId,
        details: { fotos: [guardadas.motivo] },
      });
    }
    caminhos = guardadas.caminhos;
  }

  // A gravação vai pelo client de serviço: `authenticated` não grava nem lê `custo_cents`
  // (migration 1068), e o papel `manager` já foi cobrado acima. O filtro de
  // `organization_id` da sessão é o que segura o escopo — sem RLS neste client.
  const { data, error } = await createAdminClient()
    .from("catalog_products")
    .update({ ...campos, ...(caminhos ? { fotos: caminhos, fotos_origem: null } : {}) })
    .eq("organization_id", orgId)
    .eq("id", id)
    .select(COLUNAS_DO_PRODUTO)
    .maybeSingle();

  if (error) {
    // O update falhou depois do upload: os arquivos novos não são de ninguém.
    if (caminhos?.length) await apagarDoBucket(orgId, id, caminhos, requestId);
    if (error.code === "23505") {
      return fail("conflict", t("Já existe um produto com esse código."), 409, { requestId });
    }
    // 23514 = o CHECK de preço: valor fixo sem preço (ex.: PATCH só com
    // `preco_cents: null` num produto fixo). É corpo inválido, não falha nossa.
    if (error.code === "23514") {
      return fail("validation_failed", t("Dados inválidos."), 422, { requestId });
    }
    return fail("internal_error", "Erro ao salvar o produto.", 500, { requestId });
  }
  // `maybeSingle` devolve null quando a RLS barrou ou o id não é desta org — os
  // dois são "não existe para você", e 404 é a resposta honesta.
  if (!data) {
    if (caminhos?.length) await apagarDoBucket(orgId, id, caminhos, requestId);
    return fail("not_found", t("Produto não encontrado."), 404, { requestId });
  }

  // A foto que a lista nova não trouxe sai do bucket — a mesma limpeza que a
  // reimportação da planilha faz depois de gravar.
  if (caminhos) {
    const substituidas = antigas.filter((c) => !caminhos!.includes(c));
    await apagarDoBucket(orgId, id, substituidas, requestId);
  }

  await audit({
    organizationId: orgId,
    ...atorDoAudit(authz),
    action: "catalog_product.updated",
    resourceType: "catalog_products",
    resourceId: id,
    requestId,
  });

  return ok(data, { requestId });
}

export async function DELETE(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
): Promise<Response> {
  const supportDenied = await requireSupportWrite();
  if (supportDenied) return supportDenied;

  const requestId = randomUUID();
  const authz = await requireRole("manager", { requestId, resource: "catalog_products" });
  if (!authz.ok) return authz.response;
  const t = (texto: string) => traduzir(texto, authz.user.idioma);
  const { id } = await params;

  const supabase = await createClient();
  const { data, error } = await supabase
    .from("catalog_products")
    .delete()
    .eq("organization_id", authz.org.orgId)
    .eq("id", id)
    .select("id, fotos")
    .maybeSingle();

  if (error) return fail("internal_error", "Erro ao remover o produto.", 500, { requestId });
  if (!data) return fail("not_found", t("Produto não encontrado."), 404, { requestId });
  // As fotos saem junto: a linha era a única referência a elas.
  await apagarDoBucket(authz.org.orgId, id, (data as { fotos: string[] | null }).fotos ?? [], requestId);

  await audit({
    organizationId: authz.org.orgId,
    actorUserId: authz.user.id,
    action: "catalog_product.deleted",
    resourceType: "catalog_products",
    resourceId: id,
    requestId,
  });

  return ok({ id }, { requestId });
}
