/**
 * Os dados da ORGANIZAÇÃO que um administrador edita — dados da empresa, "o que a
 * empresa faz" e as portas do menu — num único lugar.
 *
 * Quem chama: as server actions de Configurações › Empresa
 * (`updateTenant`, `atualizarPerfilDaEmpresa`, `atualizarInterfaceDaEmpresa`), a
 * rota `GET/PATCH /api/v1/settings/organizacao` e as tools MCP de organização.
 * Todas escrevem pelas MESMAS funções daqui.
 *
 * ⚠️ A AUTORIZAÇÃO NÃO MORA AQUI. Cada porta confere o seu portão antes (admin +
 * MFA na action; `role:admin` + `mcp:write` no token — token não tem segundo
 * fator, ver `lib/api/auth-dual-admin.ts`) e entrega a organização já resolvida
 * de fonte confiável. O cliente recebido é SEMPRE o admin (a única policy de
 * escrita de `organizations` é de platform admin, issue #144) e todo UPDATE
 * filtra `organization_id`.
 */
import { audit } from "@/lib/audit";
import { invalidarOrg } from "@/lib/auth/cache-curto";
import { expirarCheckoutsStripeAbertos, type StripeParaExpirar } from "@/lib/billing/stripe/expirar-checkout";
import { IMPEDIMENTO_CHECKOUT_STRIPE_ABERTO, impedimentoDeTrocaDeGateway } from "@/lib/billing/stripe/impedimento";
import { paisNormalizado } from "@/lib/billing/stripe/provedor";
import { paisesOferecidos } from "@/lib/legal/perfil-do-pais";
import { interfaceTemDestino, lerInterface, type InterfaceSettings } from "@/lib/navigation/interface";
import type { Role } from "@/lib/auth/types";
import type { TenantInput } from "@/lib/schemas/settings";
import type { createAdminClient } from "@/lib/supabase/admin";

/** O cliente de serviço — escrever em `organizations` pela sessão casa zero linhas (issue #144). */
type ClienteAdmin = ReturnType<typeof createAdminClient>;

export interface AutorDaOrganizacao {
  actorUserId?: string | null;
  actorApiTokenId?: string | null;
  requestId?: string | null;
  ip?: string | null;
  userAgent?: string | null;
}

export type ResultadoDaOrganizacao = { ok: true } | { ok: false; error: string };

/**
 * 1130 (D-253): trocar o país com assinatura viva (Stripe ou Asaas), período pago vigente ou pedido de
 * assinatura com cobrança em aberto é recusado. O país decide o gateway de quem
 * ainda não assinou; trocar com assinatura viva abria a porta para a segunda assinatura no outro gateway
 * (cobrança em dobro). Cada porta traduz o código: `MENSAGEM_PAIS_COM_ASSINATURA_VIVA` (lib/billing/stripe/provedor).
 */
export const ERRO_PAIS_COM_ASSINATURA_VIVA = "pais_com_assinatura_viva";

/**
 * 1268 (D-254): há um checkout da Stripe aberto e não deu para encerrá-lo agora (Stripe fora do ar, chave ausente
 * ou de outro modo). Não é assinatura: é esperar e tentar de novo. Cada porta traduz o código:
 * `MENSAGEM_CHECKOUT_STRIPE_ABERTO` (lib/billing/stripe/provedor).
 */
export const ERRO_PAIS_COM_CHECKOUT_STRIPE_ABERTO = "pais_com_checkout_stripe_aberto";

/**
 * `null` quando a troca pode seguir; o resultado da recusa quando não. Leitura que falha recusa.
 * TEM EFEITO EXTERNO (1268, D-254): com checkout da Stripe aberto, expira a sessão na Stripe antes de liberar.
 * Chamar só quando a troca vai mesmo ser gravada em seguida, nunca como pré-checagem de tela.
 * Exportada para as portas que não passam por `atualizarDadosDaEmpresa`: a gestão de tenants do
 * admin da plataforma (`PATCH /api/v1/admin/tenants/[id]`) e as boas-vindas do onboarding.
 */
export async function recusaDaTrocaDePais(
  admin: ClienteAdmin,
  organizationId: string,
  paisNovo: string | null,
  /** Só para teste: a Stripe que expira o checkout aberto. Padrão: a chave da instalação. */
  stripe?: StripeParaExpirar | null,
): Promise<ResultadoDaOrganizacao | null> {
  const { data, error } = await admin.from("organizations").select("country").eq("id", organizationId).maybeSingle();
  if (error) return { ok: false, error: "internal_error" };
  const paisAtual = (data as { country?: string | null } | null)?.country ?? null;
  // O formulário manda o país em todo salvar: só a TROCA de verdade confere o contrato (nulo e BR são o mesmo).
  if (paisNormalizado(paisAtual) === paisNormalizado(paisNovo)) return null;
  try {
    // Assinatura viva, período pago vigente (a régua do Asaas), pedido do Asaas com cobrança em aberto ou
    // checkout da Stripe ainda pagável (1268, D-254).
    let impedimento = await impedimentoDeTrocaDeGateway(admin, organizationId);
    if (impedimento === IMPEDIMENTO_CHECKOUT_STRIPE_ABERTO) {
      // Só o checkout aberto impede: expira na Stripe e relê. Sessão já paga vale como assinatura; falha da
      // Stripe ou chave ausente pedem nova tentativa, porque a sessão continua pagável no gateway que o país
      // novo abandonaria.
      const desfecho = await expirarCheckoutsStripeAbertos(admin, organizationId, stripe);
      if (desfecho === "paga") return { ok: false, error: ERRO_PAIS_COM_ASSINATURA_VIVA };
      if (desfecho === "falhou") return { ok: false, error: ERRO_PAIS_COM_CHECKOUT_STRIPE_ABERTO };
      impedimento = await impedimentoDeTrocaDeGateway(admin, organizationId);
    }
    // Outra sessão aberta no meio tempo (outra aba): pede nova tentativa, não fala em assinatura.
    if (impedimento === IMPEDIMENTO_CHECKOUT_STRIPE_ABERTO) {
      return { ok: false, error: ERRO_PAIS_COM_CHECKOUT_STRIPE_ABERTO };
    }
    if (impedimento !== null) {
      return { ok: false, error: ERRO_PAIS_COM_ASSINATURA_VIVA };
    }
  } catch {
    return { ok: false, error: "internal_error" };
  }
  return null;
}

export interface ConfiguracaoDaOrganizacao {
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
  o_que_faz: string | null;
  interface_settings: unknown;
}

const COLUNAS =
  "display_name, legal_name, cnpj, country, timezone, locale, currency, media_retention_days, media_retention_enforced, dpo_email, dpo_name, privacy_policy_url, onboarding_state, interface_settings";

export async function lerConfiguracaoDaOrganizacao(
  admin: ClienteAdmin,
  organizationId: string,
): Promise<ConfiguracaoDaOrganizacao | null> {
  const { data, error } = await admin
    .from("organizations")
    .select(COLUNAS)
    .eq("id", organizationId)
    .maybeSingle();
  if (error || !data) return null;
  const { onboarding_state, ...resto } = data as unknown as Record<string, unknown> & {
    onboarding_state: { welcome?: { o_que_faz?: string } } | null;
  };
  return {
    ...(resto as unknown as Omit<ConfiguracaoDaOrganizacao, "o_que_faz">),
    o_que_faz: onboarding_state?.welcome?.o_que_faz ?? null,
  };
}

function metaDoAudit(autor: AutorDaOrganizacao) {
  return {
    actorUserId: autor.actorUserId ?? null,
    actorApiTokenId: autor.actorApiTokenId ?? null,
    requestId: autor.requestId ?? null,
    ip: autor.ip ?? null,
    userAgent: autor.userAgent ?? null,
  };
}

async function emitirOrgAtualizada(admin: ClienteAdmin, organizationId: string, requestId: string | null | undefined) {
  await admin
    .rpc("emit_event", {
      p_event_type: "org.updated",
      p_entity_kind: "organization",
      p_entity_id: organizationId,
      p_payload: { organization_id: organizationId },
      p_metadata: { request_id: requestId ?? null },
      p_organization_id: organizationId,
    })
    .then(({ error: e }) => {
      if (e) console.error("[organizacao] emit_event failed", e.message);
    });
}

/**
 * Dados da empresa (`updateTenant`). `dados` já passou por `tenantSchema` (inteiro) ou por
 * `tenantSchema.pick(...)` (só as chaves enviadas): grava e audita SÓ as chaves presentes.
 * Antes o PATCH parcial regravava as dez colunas com o valor lido e auditava as dez como
 * alteradas, e um valor antigo inválido (CNPJ legado, por exemplo) travava qualquer outra edição.
 */
export async function atualizarDadosDaEmpresa(
  admin: ClienteAdmin,
  organizationId: string,
  dados: Partial<TenantInput>,
  autor: AutorDaOrganizacao,
): Promise<ResultadoDaOrganizacao> {
  // O país só entra se tiver PERFIL REVISADO (issue #1033): é a lista que o
  // seletor mostra, e é ela que a gravação confere — nem por API entra país sem lei revisada.
  const pais = dados.country ?? null;
  if ("country" in dados && pais !== null && !paisesOferecidos().some((p) => p.codigo === pais)) {
    return { ok: false, error: `País sem perfil revisado: ${pais}` };
  }
  if ("country" in dados) {
    const recusa = await recusaDaTrocaDePais(admin, organizationId, pais);
    if (recusa) return recusa;
  }

  const COLUNAS_DA_EMPRESA = [
    "display_name",
    "legal_name",
    "cnpj",
    "country",
    "timezone",
    "locale",
    "currency",
    "media_retention_days",
    "media_retention_enforced",
    "dpo_email",
    "dpo_name",
    "privacy_policy_url",
  ] as const;
  const NULAVEIS = new Set<string>(["cnpj", "country", "dpo_email", "dpo_name", "privacy_policy_url"]);
  const patch: Record<string, unknown> = {};
  for (const coluna of COLUNAS_DA_EMPRESA) {
    if (!(coluna in dados)) continue;
    const valor = (dados as Record<string, unknown>)[coluna];
    patch[coluna] = valor === undefined && NULAVEIS.has(coluna) ? null : valor;
  }
  const alteradas = Object.keys(patch);
  if (alteradas.length === 0) return { ok: true };

  // #3696: nome, idioma, fuso, moeda e país viajam no snapshot de permissões de
  // cada membro, e o idioma decide a tela inteira. Derruba o snapshot de todos os
  // membros antes e depois: uma requisição concorrente pode regravar o valor velho
  // no meio do UPDATE. Aqui, e não em quem chama: tela, API e MCP passam por este ponto.
  invalidarOrg(organizationId);
  const { error } = await admin.from("organizations").update(patch).eq("id", organizationId);
  invalidarOrg(organizationId);
  if (error) {
    // CNPJ é único na instalação: a mensagem precisa dizer isso, não o texto do Postgres.
    if (error.code === "23505") return { ok: false, error: "cnpj_em_uso" };
    return { ok: false, error: error.message };
  }

  await audit({
    action: "org.updated",
    ...metaDoAudit(autor),
    organizationId,
    resourceType: "organization",
    resourceId: organizationId,
    metadata: { fields_changed: alteradas },
  });
  await emitirOrgAtualizada(admin, organizationId, autor.requestId);
  return { ok: true };
}

/** "O que a empresa faz" (`atualizarPerfilDaEmpresa`), no mesmo lugar do onboarding. */
export async function atualizarPerfilDaOrganizacao(
  admin: ClienteAdmin,
  organizationId: string,
  oQueFaz: string,
  autor: AutorDaOrganizacao,
): Promise<ResultadoDaOrganizacao> {
  const { data: atual, error: erroDeLeitura } = await admin
    .from("organizations")
    .select("onboarding_state")
    .eq("id", organizationId)
    .maybeSingle<{ onboarding_state: Record<string, unknown> | null }>();
  if (erroDeLeitura || !atual) return { ok: false, error: "internal_error" };

  const estado = atual.onboarding_state ?? {};
  const welcome = (estado.welcome ?? {}) as Record<string, unknown>;
  const { error } = await admin
    .from("organizations")
    .update({ onboarding_state: { ...estado, welcome: { ...welcome, o_que_faz: oQueFaz } } })
    .eq("id", organizationId);
  if (error) return { ok: false, error: "internal_error" };

  await audit({
    action: "org.updated",
    ...metaDoAudit(autor),
    organizationId,
    resourceType: "organization",
    resourceId: organizationId,
    // O texto livre NÃO entra no audit (append-only, retenção de 5 anos): só o nome do campo.
    metadata: { fields_changed: ["o_que_faz"] },
  });
  return { ok: true };
}

/**
 * Lê `interface_settings`, aplica `mesclar` sobre o gravado e grava, com audit e evento.
 *
 * A coluna é dividida entre o menu e a trava do Inbox (#3012): cada porta só troca a
 * SUA parte, por isso a leitura antes da gravação. Ler-e-gravar não é atômico; dois
 * admins salvando no mesmo segundo ainda disputam (merge em SQL se isso aparecer).
 */
export async function gravarInterfaceDaOrganizacao(
  admin: ClienteAdmin,
  organizationId: string,
  mesclar: (gravada: unknown) => InterfaceSettings,
  autor: AutorDaOrganizacao,
): Promise<ResultadoDaOrganizacao> {
  const { data: atual, error: erroLeitura } = await admin
    .from("organizations")
    .select("interface_settings")
    .eq("id", organizationId)
    .maybeSingle<{ interface_settings: unknown }>();
  if (erroLeitura) return { ok: false, error: "internal_error" };
  const novo = mesclar(atual?.interface_settings);

  // #3696: `interface_settings` da empresa viaja dentro do snapshot de permissões de
  // CADA membro (o menu lateral sai dele), e o cache curto é por usuário. Antes e
  // depois da escrita, como em `atualizarDadosDaEmpresa`.
  invalidarOrg(organizationId);
  const { error } = await admin
    .from("organizations")
    .update({ interface_settings: novo })
    .eq("id", organizationId);
  if (error) return { ok: false, error: "internal_error" };
  invalidarOrg(organizationId);

  await audit({
    action: "org.interface_changed",
    ...metaDoAudit(autor),
    organizationId,
    resourceType: "organization",
    resourceId: organizationId,
    metadata: { fields_changed: ["interface_settings"], interface_settings: novo },
  });
  // Mesmo TIPO de evento de `updateTenant`: um tipo novo não teria assinante.
  await emitirOrgAtualizada(admin, organizationId, autor.requestId);
  return { ok: true };
}

function travaGravada(raw: unknown): boolean {
  return typeof raw === "object" && raw !== null && (raw as Record<string, unknown>).bloquearAteAssumir === true;
}

/**
 * As portas do menu da empresa (`atualizarInterfaceDaEmpresa`, rota e MCP). `settings` já
 * passou pelo schema.
 *
 * O MENU NUNCA GRAVA A TRAVA DO INBOX (#3012): as duas moram no mesmo campo, e quem salva o
 * menu carrega o `bloquearAteAssumir` que leu antes (ou monta o objeto do zero). O valor de
 * entrada é descartado SEMPRE, e o gravado fica. Quem liga e desliga a trava é
 * `atualizarBloqueioAteAssumirDaOrganizacao`.
 */
export async function atualizarInterfaceDaOrganizacao(
  admin: ClienteAdmin,
  organizationId: string,
  settings: InterfaceSettings,
  papel: Role,
  autor: AutorDaOrganizacao,
): Promise<ResultadoDaOrganizacao> {
  // Recusa a seleção que deixaria a empresa sem NENHUMA área além das essenciais.
  if (!interfaceTemDestino(settings, papel)) return { ok: false, error: "sem_area" };

  const { bloquearAteAssumir: _doInput, ...menu } = settings;
  return gravarInterfaceDaOrganizacao(
    admin,
    organizationId,
    (gravada) => ({ ...menu, ...(travaGravada(gravada) ? { bloquearAteAssumir: true } : {}) }),
    autor,
  );
}

/** Liga e desliga SÓ a trava do Inbox (#3012). Desligar REMOVE a chave: ausente = desligado. */
export async function atualizarBloqueioAteAssumirDaOrganizacao(
  admin: ClienteAdmin,
  organizationId: string,
  ligado: boolean,
  autor: AutorDaOrganizacao,
): Promise<ResultadoDaOrganizacao> {
  return gravarInterfaceDaOrganizacao(
    admin,
    organizationId,
    (gravada) => {
      const { bloquearAteAssumir: _anterior, ...menu } = lerInterface(gravada).settings;
      return ligado ? { ...menu, bloquearAteAssumir: true } : menu;
    },
    autor,
  );
}
