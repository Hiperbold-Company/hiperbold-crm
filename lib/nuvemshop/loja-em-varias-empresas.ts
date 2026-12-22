/**
 * A mesma loja da Nuvemshop em mais de uma organização.
 *
 * Os webhooks acham a organização pelo número da loja. Com duas linhas o
 * `.maybeSingle()` devolve PGRST116, e TODO aviso da loja (o `customers/redact`
 * inclusive) era tratado como "loja não encontrada". O callback de instalação
 * agora tira o número das linhas de outras organizações; se ainda houver duas
 * (dois callbacks ao mesmo tempo), o aviso é recusado com 409 em vez de se
 * escolher uma.
 */
import type { NextResponse } from "next/server";

import { fail } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import { getConfig } from "@/lib/nuvemshop/config";
import { verifyHmac } from "@/lib/nuvemshop/oauth";
import type { createAdminClient } from "@/lib/supabase/admin";

type Admin = ReturnType<typeof createAdminClient>;

/** A Nuvemshop reentrega por até 48 h; 7 dias dão folga para atraso. */
export const JANELA_DE_REINSTALACAO_MS = 7 * 24 * 60 * 60 * 1000;

/** O erro do `.maybeSingle()` quando o número da loja casou com mais de uma linha. */
export function lojaEmMaisDeUmaEmpresa(erro: { code?: string } | null): boolean {
  return erro?.code === "PGRST116";
}

/**
 * 409 auditado. A assinatura é conferida antes de gravar: sem ela, quem soubesse
 * o número da loja encheria a auditoria. Sem organização: nomear uma no registro
 * da outra mostraria quem mais usa a instalação.
 */
export async function recusarLojaEmMaisDeUmaEmpresa(
  rawBody: string,
  assinatura: string | null,
  storeId: string,
  evento: string,
): Promise<NextResponse> {
  const cfg = getConfig();
  if (!cfg || !verifyHmac(rawBody, assinatura, cfg.clientSecret)) {
    return fail("unauthenticated", "invalid_signature", 401);
  }
  await audit({
    action: "nuvemshop.webhook_store_in_multiple_orgs",
    metadata: { store_id: storeId, event: evento },
  });
  return fail("state_conflict", "store_id_in_multiple_organizations", 409);
}

/**
 * Tira o número da loja de toda linha dela em OUTRAS organizações: a linha antiga
 * é desconectada e perde as credenciais, e a organização antiga recebe o registro
 * na auditoria, só com ids. Devolve quantas linhas foram liberadas.
 */
export async function liberarLojaDeOutrasEmpresas(
  admin: Admin,
  orgId: string,
  storeId: string,
): Promise<number> {
  // Cruza organizações de propósito: é a mesma loja, e quem chama acabou de provar
  // o controle dela pelo OAuth.
  const { data, error } = await admin
    .from("tenant_integrations")
    .select("id, organization_id, store_metadata")
    .eq("provider", "nuvemshop")
    .eq("store_metadata->>store_id", storeId);
  if (error) throw new Error(`lookup_failed: ${error.message}`);

  let liberadas = 0;
  for (const linha of data ?? []) {
    if (linha.organization_id === orgId) continue;
    const { store_id: _numero, ...resto } = (linha.store_metadata ?? {}) as Record<string, unknown>;
    const { error: erroDaEscrita } = await admin
      .from("tenant_integrations")
      .update({
        store_metadata: resto,
        status: "disconnected",
        status_reason: "store_released_to_other_org",
        // A coluna é NOT NULL: bytea vazio.
        oauth_access_token_encrypted: "\\x",
        oauth_refresh_token_encrypted: null,
      })
      .eq("id", linha.id)
      .eq("organization_id", linha.organization_id);
    if (erroDaEscrita) throw new Error(`update_failed: ${erroDaEscrita.message}`);
    liberadas += 1;
    await audit({
      action: "nuvemshop.store_released_to_other_org",
      organizationId: linha.organization_id,
      resourceType: "tenant_integration",
      resourceId: linha.id,
      metadata: { store_id: storeId },
      bypassedRls: true,
    });
  }
  return liberadas;
}

/**
 * A loja mudou de organização há pouco? O `store/redact` só traz o número da
 * loja: a reentrega do aviso da instalação ANTERIOR cairia em quem tem a loja
 * agora. Lança no erro: sem a resposta, também não se destrói nada.
 */
export async function lojaTrocouDeEmpresaRecentemente(
  admin: Admin,
  storeId: string,
  agora: Date = new Date(),
): Promise<boolean> {
  const { data, error } = await admin
    .from("api_audit_log")
    .select("id")
    .eq("action", "nuvemshop.store_released_to_other_org")
    .eq("metadata->>store_id", storeId)
    .eq("bypassed_rls", true)
    .not("organization_id", "is", null)
    .gte("created_at", new Date(agora.getTime() - JANELA_DE_REINSTALACAO_MS).toISOString())
    .limit(1);
  if (error) throw new Error(`release_lookup_failed: ${error.message}`);
  return (data ?? []).length > 0;
}
