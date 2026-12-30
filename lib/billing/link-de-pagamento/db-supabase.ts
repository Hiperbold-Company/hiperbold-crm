import "server-only";

/**
 * Leituras e escritas do link de pagamento (migration 1266), pelo service_role. A tabela é deny-all: a
 * escrita é só pelas funções `fn_billing_link_de_pagamento_gerar/_revogar/_trocar_email`. Toda consulta filtra pela
 * organização do LINK (resolvida pelo hash) ou pela do path do admin da plataforma, nunca pelo corpo.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import { hashDoCodigo, novoCodigo } from "./codigo";
import type { ContratoDoLink, DbDoLink, EmpresaDoLink, LinkResolvido } from "./link";

/** Organização apagada pela LGPD ou arquivada não paga nada (o link responde como inválido). */
const STATUS_SEM_PAGAMENTO = new Set(["redacted", "archived"]);

export function dbDoLink(admin: SupabaseClient): DbDoLink {
  return {
    async resolver(hash): Promise<LinkResolvido | null> {
      const { data, error } = await admin
        .from("billing_links_de_pagamento")
        .select("id, organization_id, criado_por, email_cobranca")
        .eq("token_hash", hash)
        .is("revogado_em", null)
        .maybeSingle();
      if (error) throw new Error(`ler billing_links_de_pagamento: ${error.code ?? ""}`);
      if (!data) return null;
      const l = data as { id: string; organization_id: string; criado_por: string; email_cobranca: string | null };
      return { id: l.id, organizationId: l.organization_id, criadoPor: l.criado_por, emailDeCobranca: l.email_cobranca };
    },
    async empresa(organizationId): Promise<EmpresaDoLink | null> {
      const { data, error } = await admin
        .from("organizations")
        .select("display_name, country, status")
        .eq("id", organizationId)
        .maybeSingle();
      if (error) throw new Error(`ler organizations (link): ${error.code ?? ""}`);
      const org = data as { display_name: string | null; country: string | null; status: string | null } | null;
      if (!org || STATUS_SEM_PAGAMENTO.has(org.status ?? "")) return null;
      return { nome: org.display_name?.trim() || "—", pais: org.country };
    },
    async contrato(organizationId): Promise<ContratoDoLink | null> {
      const { data, error } = await admin
        .from("billing_contracts")
        .select("plan_id, cycle, billing_plans(code)")
        .eq("organization_id", organizationId)
        .maybeSingle();
      if (error) throw new Error(`ler billing_contracts (link): ${error.code ?? ""}`);
      if (!data) return null;
      const c = data as unknown as { plan_id: string; cycle: string | null; billing_plans: { code: string } | null };
      return { planId: c.plan_id, planCode: c.billing_plans?.code ?? null, cycle: c.cycle };
    },
  };
}

export interface LinkVivo {
  id: string;
  criadoEm: string;
  /** `null` = nenhum escolhido: vale o do administrador mais antigo com acesso. */
  emailDeCobranca: string | null;
}

/** O link vivo da empresa, para o painel (id, data e e-mail de cobrança; o hash nunca sai daqui). Lança no erro. */
export async function linkVivoDaEmpresa(admin: SupabaseClient, organizationId: string): Promise<LinkVivo | null> {
  const { data, error } = await admin
    .from("billing_links_de_pagamento")
    .select("id, created_at, email_cobranca")
    .eq("organization_id", organizationId)
    .is("revogado_em", null)
    .maybeSingle();
  if (error) throw new Error(`ler link vivo: ${error.code ?? ""}`);
  const l = data as { id: string; created_at: string; email_cobranca: string | null } | null;
  return l ? { id: l.id, criadoEm: l.created_at, emailDeCobranca: l.email_cobranca } : null;
}

/**
 * Gera o código novo e grava só o hash (a função revoga o vivo anterior na mesma transação). O código volta
 * UMA vez, para a tela de quem gerou; depois não há como lê-lo de novo.
 */
export async function gerarLinkDePagamento(
  admin: SupabaseClient,
  organizationId: string,
  actorId: string,
  email: string,
): Promise<{ codigo: string; linkId: string; criadoEm: string; revogados: number }> {
  const codigo = novoCodigo();
  const { data, error } = await admin.rpc("fn_billing_link_de_pagamento_gerar", {
    p_org: organizationId,
    p_hash: hashDoCodigo(codigo),
    p_actor: actorId,
    p_email: email,
  });
  const linha = Array.isArray(data) ? (data[0] as { link_id: string; link_criado_em: string; revogados: number } | undefined) : undefined;
  if (error || !linha) throw new Error(`fn_billing_link_de_pagamento_gerar: ${error?.code ?? "sem_linha"}`);
  return { codigo, linkId: linha.link_id, criadoEm: linha.link_criado_em, revogados: linha.revogados };
}

export async function revogarLinkDePagamento(admin: SupabaseClient, organizationId: string, actorId: string): Promise<number> {
  const { data, error } = await admin.rpc("fn_billing_link_de_pagamento_revogar", { p_org: organizationId, p_actor: actorId });
  if (error || typeof data !== "number") throw new Error(`fn_billing_link_de_pagamento_revogar: ${error?.code ?? ""}`);
  return data;
}

/** Troca o e-mail de cobrança do link vivo, sem gerar outro. `null` = a empresa não tem link vivo. */
export async function trocarEmailDoLinkDePagamento(
  admin: SupabaseClient,
  organizationId: string,
  email: string,
): Promise<{ linkId: string; mudou: boolean } | null> {
  const { data, error } = await admin.rpc("fn_billing_link_de_pagamento_trocar_email", { p_org: organizationId, p_email: email });
  if (error || !Array.isArray(data)) throw new Error(`fn_billing_link_de_pagamento_trocar_email: ${error?.code ?? "sem_resposta"}`);
  const linha = data[0] as { link_id: string; mudou: boolean } | undefined;
  return linha ? { linkId: linha.link_id, mudou: linha.mudou } : null;
}
