/**
 * DELETE /api/v1/leads/:id/vendas/:vendaId — exclui uma venda registrada.
 *
 * Quem pode: quem a registrou, ou gerente para cima. A venda é lida pela SESSÃO (RLS + organização): de
 * outra empresa, ou de negócio que a pessoa não enxerga, é 404. O valor do negócio se refaz no banco: a
 * soma das que restam ou, na última, a soma dos produtos ou o valor de antes das vendas. O "valor do
 * fechamento" não se exclui avulso: sai com a última venda registrada.
 */
import { randomUUID } from "node:crypto";
import { type NextRequest } from "next/server";

import { fail, falhaInterna, ok } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import { roleAtLeast } from "@/lib/auth/types";
import { traduzir } from "@/lib/i18n/dicionario";
import { requireSupportWrite } from "@/lib/impersonate/support";
import { registrarAtividadeDeVenda, valorDoNegocioDepoisDaVenda } from "@/lib/leads/vendas-do-negocio";
import { exigirPermissao } from "@/lib/permissoes/servidor";
import { ehUuid } from "@/lib/query/cursor-seguro";
import { podeExcluirVenda } from "@/lib/schemas/lead-vendas";
import { createAdminClient } from "@/lib/supabase/admin";
import { createClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";

export async function DELETE(
  _req: NextRequest,
  ctx: { params: Promise<{ id: string; vendaId: string }> },
): Promise<Response> {
  const supportDenied = await requireSupportWrite();
  if (supportDenied) return supportDenied;

  const requestId = randomUUID();
  const { id: leadId, vendaId } = await ctx.params;
  const authz = await exigirPermissao("negocios.registrar", { requestId, resource: "crm_lead_vendas" });
  if (!authz.ok) return authz.response;
  const { user, org } = authz;
  const t = (texto: string) => traduzir(texto, user.idioma ?? "pt-BR");
  if (!ehUuid(leadId) || !ehUuid(vendaId)) {
    return fail("not_found", t("Venda não encontrada."), 404, { requestId });
  }

  const supabase = await createClient();
  const { data: lida, error } = await supabase
    .from("crm_lead_vendas")
    .select("id, valor_cents, data, created_by, do_fechamento")
    .eq("organization_id", org.orgId)
    .eq("lead_id", leadId)
    .eq("id", vendaId)
    .maybeSingle();
  if (error) return falhaInterna("internal_error", error, { requestId });
  if (!lida) return fail("not_found", t("Venda não encontrada."), 404, { requestId });
  const venda = lida as {
    id: string;
    valor_cents: number;
    data: string;
    created_by: string | null;
    do_fechamento?: boolean;
  };

  if (venda.do_fechamento) {
    return fail(
      "venda_do_fechamento",
      t("O valor do fechamento sai sozinho quando a última venda registrada for excluída."),
      409,
      { requestId },
    );
  }

  if (!podeExcluirVenda(venda, user.id, roleAtLeast(org.role, "manager"))) {
    return fail("forbidden", t("Só quem registrou a venda ou um gerente pode excluí-la."), 403, { requestId });
  }

  const { data: apagada, error: erroAoApagar } = await createAdminClient()
    .from("crm_lead_vendas")
    .delete()
    .eq("organization_id", org.orgId)
    .eq("lead_id", leadId)
    .eq("id", vendaId)
    .select("id")
    .maybeSingle();
  if (erroAoApagar) return falhaInterna("internal_error", erroAoApagar, { requestId });
  // Outra pessoa excluiu entre a leitura e aqui: nada mudou, nada se audita.
  if (!apagada) return fail("not_found", t("Venda não encontrada."), 404, { requestId });

  const { data: lead } = await supabase
    .from("crm_leads")
    .select("contact_id")
    .eq("organization_id", org.orgId)
    .eq("id", leadId)
    .maybeSingle();
  await registrarAtividadeDeVenda(supabase, {
    tipo: "lead_sale_removed",
    organizationId: org.orgId,
    leadId,
    contactId: (lead as { contact_id: string | null } | null)?.contact_id ?? null,
    userId: user.id,
    vendaId,
    data: venda.data,
    requestId,
  });
  await audit({
    organizationId: org.orgId,
    actorUserId: user.id,
    action: "lead.sale_removed",
    resourceType: "crm_lead",
    resourceId: leadId,
    requestId,
    metadata: { venda_id: vendaId, valor_cents: venda.valor_cents, data: venda.data, registrada_por: venda.created_by },
  });

  return ok(
    { id: vendaId, lead_value_cents: await valorDoNegocioDepoisDaVenda(supabase, org.orgId, leadId) },
    { requestId },
  );
}
