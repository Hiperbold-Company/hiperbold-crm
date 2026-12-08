/**
 * Os DADOS CADASTRAIS da organização gravados pela gestão de tenants do admin da
 * plataforma (`PATCH /api/v1/admin/tenants/[id]`). A tela de Configurações do
 * próprio tenant (`updateTenant`), a rota `PATCH /api/v1/settings/organizacao` e
 * o MCP gravam por `atualizarDadosDaEmpresa` (`lib/organizacao/configuracao.ts`);
 * as duas gravações dividem as mesmas regras: o país com perfil revisado e a
 * trava de troca de país (`recusaDaTrocaDePais`, exportada de lá).
 *
 * O país só entra se tiver PERFIL REVISADO (issue #1033), porque é ele que
 * decide qual lei o PDF de acesso do titular cita.
 *
 * A escrita vai pelo service role porque a única policy de escrita de
 * `organizations` é a do admin da plataforma (ver o comentário em
 * `app/actions/settings/updateTenant.ts`). Quem chama já decidiu a autorização.
 */
import { invalidarOrg } from "@/lib/auth/cache-curto";
import { paisesOferecidos } from "@/lib/legal/perfil-do-pais";
import { recusaDaTrocaDePais } from "@/lib/organizacao/configuracao";
import type { TenantInput } from "@/lib/schemas/settings";
import type { createAdminClient } from "@/lib/supabase/admin";

export type ResultadoDaGravacao = { ok: true } | { ok: false; erro: string };

export async function gravarDadosCadastrais(
  admin: ReturnType<typeof createAdminClient>,
  orgId: string,
  dados: TenantInput,
): Promise<ResultadoDaGravacao> {
  const pais = dados.country ?? null;
  if (pais !== null && !paisesOferecidos().some((p) => p.codigo === pais)) {
    return { ok: false, erro: `País sem perfil revisado: ${pais}` };
  }
  // A mesma trava da tela do cliente, da API e do MCP (1130, D-253): o país decide o gateway de
  // quem ainda não assinou, e trocá-lo com assinatura viva, período pago ou cobrança em aberto
  // deixava a cobrança no provedor errado. O admin da plataforma não é exceção: empresa que mudou
  // de país com contrato vivo passa pelo encerramento da assinatura antes.
  const recusa = await recusaDaTrocaDePais(admin, orgId, pais);
  if (recusa && !recusa.ok) return { ok: false, erro: recusa.error };

  const { error } = await admin
    .from("organizations")
    .update({
      display_name: dados.display_name,
      legal_name: dados.legal_name,
      cnpj: dados.cnpj ?? null,
      country: pais,
      timezone: dados.timezone,
      locale: dados.locale,
      currency: dados.currency,
      media_retention_days: dados.media_retention_days,
      media_retention_enforced: dados.media_retention_enforced,
      dpo_email: dados.dpo_email ?? null,
      dpo_name: dados.dpo_name ?? null,
      privacy_policy_url: dados.privacy_policy_url ?? null,
    })
    .eq("id", orgId);
  // #3696: nome, idioma, fuso, moeda e país viajam no snapshot de cada membro.
  // Aqui, e não em quem chama: a tela do tenant e a gestão da plataforma passam por este ponto.
  invalidarOrg(orgId);
  if (error) {
    // CNPJ é único na instalação: dois tenants com o mesmo documento é erro de
    // cadastro, e a mensagem precisa dizer isso em vez do texto do Postgres.
    if (error.code === "23505") return { ok: false, erro: "cnpj_em_uso" };
    return { ok: false, erro: error.message };
  }
  return { ok: true };
}
