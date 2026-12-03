import { redirect } from "next/navigation";

import { requireAuth, resolveActiveOrg } from "@/lib/auth/server";
import { ROLE_RANK } from "@/lib/auth/types";
import { normalizarIdioma } from "@/lib/i18n/idiomas";
import { traduzir } from "@/lib/i18n/dicionario";
import { alineasDoArt15Visiveis, art15DoControlador } from "@/lib/legal/art15";
import { moedaServidaOu } from "@/lib/money";
import { createClient } from "@/lib/supabase/server";
import { Art15Form } from "./_art15";
import { ZonaDePerigoDaOrganizacao } from "./_danger-zone";
import { InboxDaEmpresaForm } from "./_inbox";
import { TenantForm } from "./_form";
import { InterfaceDaEmpresaForm } from "./_interface";
import { PerfilDaEmpresaForm } from "./_perfil";
import { LogoDaEmpresaForm } from "./_logo";
import { logoDaEmpresa } from "@/lib/branding/logo-da-empresa";
import { marcaDaOrganizacaoDeSettings } from "@/lib/branding/organizacao";
import { moduloLigado } from "@/lib/instalacao/modulos";
import { createAdminClient } from "@/lib/supabase/admin";
import { camposDoNegocioDosFunis } from "@/lib/leads/compras-do-contato";
import { redesignNaRequisicao } from "@/lib/redesign/chave";
import { marcaDasConfiguracoes } from "@/lib/redesign/configuracoes";
import { urlSemAcesso } from "@/lib/auth/url-do-403-servidor";
import { dominioDeEndereco } from "@/lib/email/dominio-de-envio";
import { estadoDaContaResend } from "@/lib/email/resend-da-organizacao";
import { ContaDeEmailDaEmpresaForm } from "./_conta-de-email";
import { DominioDeEnvio } from "./_dominio-de-envio";

export const dynamic = "force-dynamic";

interface OrgRow {
  display_name: string;
  legal_name: string;
  cnpj: string | null;
  country: string | null;
  timezone: string;
  locale: string;
  currency: string;
  media_retention_days: number;
  media_retention_enforced: boolean;
  dpo_email: string | null;
  dpo_name: string | null;
  privacy_policy_url: string | null;
  /** Portas escolhidas pela EMPRESA (issue #1341). Opaco aqui: quem lê é `lerInterface`. */
  interface_settings: unknown;
  onboarding_state: { welcome?: { o_que_faz?: unknown } } | null;
  /** `settings` inteiro é lido aqui; para o cliente vai SÓ o bloco `art15`. */
  settings: unknown;
}

export default async function TenantSettingsPage() {
  const user = await requireAuth();
  const activeOrg = await resolveActiveOrg(user);
  if (!activeOrg) redirect("/app");
  if (!(user.is_platform_admin && !user.support) && ROLE_RANK[activeOrg.role] < ROLE_RANK.admin) {
    redirect(await urlSemAcesso());
  }

  const supabase = await createClient();
  const { data } = await supabase
    .from("organizations")
    .select(
      "display_name, legal_name, cnpj, country, timezone, locale, currency, media_retention_days, media_retention_enforced, dpo_email, dpo_name, privacy_policy_url, interface_settings, settings, onboarding_state",
    )
    .eq("id", activeOrg.orgId)
    .maybeSingle();

  // Os campos do NEGÓCIO dos funis — a lista que a empresa escolhe para a linha
  // de "Últimas compras" (issue #3179). Leitura só de apresentação; a RLS decide
  // o que aparece. Vazia quando não há funil com campos.
  const { data: funis } = await supabase
    .from("crm_pipelines")
    .select("settings")
    .eq("organization_id", activeOrg.orgId);
  const camposDeCompra = camposDoNegocioDosFunis(funis ?? []);

  const row = (data ?? null) as OrgRow | null;
  // "O que a empresa faz" vive onde o onboarding o grava (`onboarding_state.welcome.o_que_faz`).
  const oQueFaz = row?.onboarding_state?.welcome?.o_que_faz;
  const idioma = user.idioma;
  const rd = marcaDasConfiguracoes(await redesignNaRequisicao());
  // O bloco lido pela MESMA função que o relatório lê (`art15DoControlador`):
  // o que a tela mostra é o que o PDF vai imprimir, inclusive o `null` de quem
  // deixou a alínea em branco.
  const alineas = row ? art15DoControlador(row.settings) : null;
  // A logo da empresa (avatar do seletor) vale com ou sem o módulo de marca
  // própria; o módulo só muda o texto que explica onde mais ela aparece.
  const logoAtual = row
    ? logoDaEmpresa(activeOrg.orgId, marcaDaOrganizacaoDeSettings(row.settings)?.logo_path ?? null)
    : null;
  const marcaPropriaLigada = row
    ? // Só decide uma frase: falha de leitura não derruba a tela.
      await moduloLigado(createAdminClient(), "marca_por_organizacao").catch(() => false)
    : false;

  // A conta Resend da empresa (migration 1064): o servidor lê com o service role
  // SÓ o endereço e os 4 últimos da chave. Falha de leitura vira aviso na tela.
  let contaResend: Awaited<ReturnType<typeof estadoDaContaResend>> = null;
  let contaIndisponivel = false;
  if (row) {
    try {
      contaResend = await estadoDaContaResend(createAdminClient(), activeOrg.orgId);
    } catch {
      contaIndisponivel = true;
    }
  }
  const dominioDoRemetente = dominioDeEndereco(contaResend?.from_email);

  return (
    <div className="flex h-full flex-col gap-6 p-6">
      <header data-rd-configuracoes={rd("cabecalho")}>
        <h1 className="text-2xl font-semibold tracking-tight">{traduzir("Organização", idioma)}</h1>
        <p className="text-sm text-muted-foreground">
          {traduzir("Dados da empresa, retenção de mídia, DPO. Admin only.", idioma)}
        </p>
      </header>
      {row && (
        <TenantForm
          initial={{
            display_name: row.display_name,
            legal_name: row.legal_name,
            cnpj: row.cnpj,
            // `null` na coluna é Brasil (migration 0277): o seletor não tem
            // opção vazia, então o país padrão aparece EXPLÍCITO. Salvar sem
            // trocar nada grava `BR` onde estava `null` — mesmo país, mesma
            // lei, mesmo calendário; o que muda é a linha deixar de depender
            // do default implícito.
            country: row.country ?? "BR",
            timezone: row.timezone,
            // `en-US` saiu da lista (nunca teve tradução). Uma linha antiga
            // com ele cai no padrão em vez de quebrar a tela.
            locale: normalizarIdioma(row.locale),
            currency: moedaServidaOu(row.currency),
            media_retention_days: row.media_retention_days,
            media_retention_enforced: row.media_retention_enforced,
            dpo_email: row.dpo_email,
            dpo_name: row.dpo_name,
            privacy_policy_url: row.privacy_policy_url,
          }}
        />
      )}
      {row && (
        <LogoDaEmpresaForm
          logoUrl={logoAtual}
          nome={row.display_name}
          marcaPropriaLigada={marcaPropriaLigada}
        />
      )}
      {row && <PerfilDaEmpresaForm initial={typeof oQueFaz === "string" ? oQueFaz : ""} />}
      {row && alineas && alineasDoArt15Visiveis(row.country) && (
        <Art15Form
          pais={row.country}
          initial={{
            finalidades: alineas.finalidades ?? "",
            destinatarios: alineas.destinatarios ?? "",
            prazo_conservacao: alineas.prazo_conservacao ?? "",
          }}
        />
      )}
      {row && (
        <InterfaceDaEmpresaForm
          initial={row.interface_settings}
          role={activeOrg.role}
          camposDeCompra={camposDeCompra}
        />
      )}
      {row && <InboxDaEmpresaForm initial={row.interface_settings} />}
      {row && (
        <ContaDeEmailDaEmpresaForm
          conta={{
            from_email: contaResend?.from_email ?? null,
            last4: contaResend?.api_key_last4 ?? null,
            indisponivel: contaIndisponivel,
          }}
        />
      )}
      {row && (
        <DominioDeEnvio
          key={dominioDoRemetente ?? "sem-conta"}
          dominioInicial={dominioDoRemetente}
          contaIndisponivel={contaIndisponivel}
          idioma={idioma}
        />
      )}
      {row && <ZonaDePerigoDaOrganizacao displayName={row.display_name} />}
    </div>
  );
}
