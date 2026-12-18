/**
 * O Checkout da Stripe dos planos (empresas dos EUA, D-253): Checkout Session
 * hospedada, `mode=subscription`, em USD, com e-mail e endereço coletados pela
 * própria Stripe. Nada de CPF/CNPJ nem campo brasileiro.
 *
 * A organização sai SEMPRE da sessão de quem chamou (a rota passa
 * `organizationId`), nunca do corpo. Ela vai no metadata da sessão e da
 * assinatura, que só o servidor escreve; o webhook confere esse metadata
 * contra o customer gravado em `billing_stripe_clientes` ANTES da sessão.
 */
import { createHash, randomUUID } from "node:crypto";

import type { ModoDaChaveStripe } from "@/lib/stripe/comum";

import { ErroDaStripePlanos, type ClienteStripePlanos } from "./cliente";
import { assinaturaVivaEmAlgumGateway, type ContratoDoProvedor } from "./provedor";

export const CICLOS_STRIPE = ["monthly", "semiannual", "yearly"] as const;
export type CicloStripe = (typeof CICLOS_STRIPE)[number];

export interface PrecosEmDolar {
  monthly: number | null;
  semiannual: number | null;
  yearly: number | null;
}

export interface PlanoEmDolar {
  id: string;
  code: string;
  name: string;
  usd: PrecosEmDolar;
}

export function precoDoCiclo(plano: Pick<PlanoEmDolar, "usd">, ciclo: CicloStripe): number | null {
  const v = plano.usd[ciclo];
  return typeof v === "number" && Number.isInteger(v) && v > 0 ? v : null;
}

export function temPrecoEmDolar(plano: Pick<PlanoEmDolar, "usd">): boolean {
  return CICLOS_STRIPE.some((c) => precoDoCiclo(plano, c) !== null);
}

const RECORRENCIA: Record<CicloStripe, { interval: "month" | "year"; interval_count: number }> = {
  monthly: { interval: "month", interval_count: 1 },
  semiannual: { interval: "month", interval_count: 6 },
  yearly: { interval: "year", interval_count: 1 },
};

export interface EntradaDaSessao {
  customer: string;
  organizationId: string;
  plano: PlanoEmDolar;
  ciclo: CicloStripe;
  precoCents: number;
  urlDeSucesso: string;
  urlDeCancelamento: string;
  termosVersao: string;
  /** Epoch (s) em que a sessão expira; sai de `validadeDaSessao`. */
  expiraEm: number;
}

/**
 * A sessão de checkout vale ~30 min, não as 24 h padrão da Stripe: menos tempo
 * para dois checkouts abertos em paralelo virarem duas assinaturas, e o preço
 * guardado na sessão não sobrevive a uma troca de preço no admin.
 *
 * A Stripe aceita de 30 min a 24 h DEPOIS da criação: exatamente 30 min a
 * partir do nosso relógio chega lá abaixo do mínimo (latência, relógio), então
 * o piso aqui é 31 min. E o valor é ESTÁVEL dentro de uma janela de 10 min,
 * que também entra na chave de idempotência: a repetição com a mesma chave
 * manda o MESMO corpo (a Stripe recusa chave repetida com parâmetro diferente),
 * e a validade fica entre 31 e 41 min.
 */
export const JANELA_DA_SESSAO_S = 10 * 60;
export const VALIDADE_MINIMA_DA_SESSAO_S = 31 * 60;

export function validadeDaSessao(agora: Date): { janela: number; expiraEm: number } {
  const janela = Math.floor(agora.getTime() / 1000 / JANELA_DA_SESSAO_S);
  return { janela, expiraEm: (janela + 1) * JANELA_DA_SESSAO_S + VALIDADE_MINIMA_DA_SESSAO_S };
}

/** O corpo do POST /checkout/sessions. Função pura, testada direto. */
export function corpoDaSessaoDeCheckout(e: EntradaDaSessao): Record<string, unknown> {
  const metadata = {
    organization_id: e.organizationId,
    plan_id: e.plano.id,
    plan_code: e.plano.code,
    ciclo: e.ciclo,
    termos_versao: e.termosVersao,
  };
  return {
    mode: "subscription",
    customer: e.customer,
    client_reference_id: e.organizationId,
    line_items: [
      {
        quantity: 1,
        price_data: {
          currency: "usd",
          unit_amount: e.precoCents,
          recurring: RECORRENCIA[e.ciclo],
          product_data: { name: e.plano.name },
        },
      },
    ],
    // Cupom (promotion code) criado pelo dono no painel da Stripe da plataforma: o banco compara os pisos
    // com o valor antes do desconto (migration 1190).
    allow_promotion_codes: true,
    billing_address_collection: "required",
    customer_update: { address: "auto", name: "auto" },
    locale: "en",
    success_url: e.urlDeSucesso,
    cancel_url: e.urlDeCancelamento,
    expires_at: e.expiraEm,
    metadata,
    subscription_data: { metadata },
  };
}

/**
 * De onde a compra partiu, decidido no SERVIDOR (`precisaPagarAntesDeConfigurar`): o passo de pagamento
 * do onboarding ou Configurações › Plano. Escolhe a volta numa lista fechada; nada vem do navegador.
 */
export type OrigemDaCompra = "onboarding" | "configuracoes" | "link";

/**
 * As URLs de volta passam pela ponte `/voltar-do-pagamento` (o cookie `Strict` não viaja da Stripe). A compra
 * pelo link de pagamento (`/pagar/<código>`) volta à página pública `/pagar/concluido`: quem pagou pode não ter
 * login no CRM, e o código do link nunca vai à Stripe.
 */
export function urlsDeVoltaDaStripe(
  urlDoApp: string,
  origem: OrigemDaCompra = "configuracoes",
): { sucesso: string; cancelado: string; portal: string } | null {
  if (!URL.canParse(urlDoApp)) return null;
  const base = new URL(urlDoApp);
  if (base.protocol !== "https:" && base.protocol !== "http:") return null;
  if (origem === "link") {
    const fim = `${base.origin}/pagar/concluido?r=`;
    return { sucesso: `${fim}ok`, cancelado: `${fim}cancelado`, portal: `${base.origin}/voltar-do-pagamento?para=plano` };
  }
  const ponte = `${base.origin}/voltar-do-pagamento?para=`;
  const prefixo = origem === "onboarding" ? "stripe-onboarding" : "stripe";
  return { sucesso: `${ponte}${prefixo}-sucesso`, cancelado: `${ponte}${prefixo}-cancelado`, portal: `${ponte}plano` };
}

export type ContratoParaStripe = ContratoDoProvedor;

export interface DbDaStripePlanos {
  lerPlanoAVenda(code: string): Promise<PlanoEmDolar | null>;
  lerContrato(organizationId: string): Promise<ContratoParaStripe | null>;
  /** `fn_billing_impedimento_de_troca_de_gateway`: período pago vigente ou pedido do Asaas em aberto. */
  lerImpedimento(organizationId: string): Promise<string | null>;
  lerCliente(organizationId: string, modo: ModoDaChaveStripe): Promise<string | null>;
  vincularCliente(organizationId: string, modo: ModoDaChaveStripe, customer: string, actorId: string): Promise<string>;
  nomeDaOrganizacao(organizationId: string): Promise<string>;
}

export interface DependenciasDoCheckout {
  db: DbDaStripePlanos;
  cliente: ClienteStripePlanos;
  modo: ModoDaChaveStripe;
  urlDoApp: string;
  /** De onde a compra partiu (decidido pela rota, no servidor); padrão Configurações. */
  origem?: OrigemDaCompra;
  /** Injetável só para teste; padrão `() => new Date()`. */
  agora?: () => Date;
}

export type CodigoDaRecusa =
  | "plano_indisponivel"
  | "sem_preco_em_usd"
  | "assinatura_ativa"
  | "periodo_ou_cobranca_em_aberto"
  | "provedor_indisponivel"
  | "erro_interno";

export type ResultadoDoCheckout =
  | { ok: true; url: string; sessaoId: string }
  | { ok: false; codigo: CodigoDaRecusa };

export function assinaturaViva(c: ContratoParaStripe | null): boolean {
  return assinaturaVivaEmAlgumGateway(c);
}

function chaveDoEmail(customer: string, email: string): string {
  return `hc-planos-cliente-email-${customer}-${createHash("sha256").update(email).digest("hex").slice(0, 16)}`;
}

export async function iniciarCheckoutStripe(
  deps: DependenciasDoCheckout,
  entrada: {
    organizationId: string;
    actorId: string;
    planCode: string;
    ciclo: CicloStripe;
    termosVersao: string;
    chave?: string;
    /**
     * O e-mail do customer na Stripe (link de pagamento: o admin mais antigo da EMPRESA, nunca o de quem abriu o
     * link). Ausente, segue como o "Assinar": a Stripe pede no Checkout.
     */
    email?: string | null;
  },
): Promise<ResultadoDoCheckout> {
  const urls = urlsDeVoltaDaStripe(deps.urlDoApp, deps.origem);
  if (!urls) return { ok: false, codigo: "erro_interno" };

  const plano = await deps.db.lerPlanoAVenda(entrada.planCode);
  if (!plano) return { ok: false, codigo: "plano_indisponivel" };
  const precoCents = precoDoCiclo(plano, entrada.ciclo);
  if (precoCents === null) return { ok: false, codigo: "sem_preco_em_usd" };

  // Quem já tem assinatura viva (Stripe ou Asaas) troca cartão ou cancela no portal, não assina de novo.
  if (assinaturaViva(await deps.db.lerContrato(entrada.organizationId))) {
    return { ok: false, codigo: "assinatura_ativa" };
  }
  // Período pago vigente (Pix anual, parcelado) ou pedido do Asaas com cobrança em aberto: a assinatura da
  // Stripe somaria outra cobrança por cima. Mesma régua do Asaas, no banco.
  if ((await deps.db.lerImpedimento(entrada.organizationId)) !== null) {
    return { ok: false, codigo: "periodo_ou_cobranca_em_aberto" };
  }

  try {
    const email = entrada.email ?? null;
    let customer = await deps.db.lerCliente(entrada.organizationId, deps.modo);
    if (!customer) {
      const criado = await deps.cliente.criarCliente(
        { organizationId: entrada.organizationId, nome: await deps.db.nomeDaOrganizacao(entrada.organizationId), email },
        // Determinística: dois cliques simultâneos não criam dois customers na Stripe. Com e-mail o corpo muda, e
        // a Stripe recusa a mesma chave com outro corpo: o sufixo separa as duas formas.
        `hc-planos-cliente-${deps.modo}-${entrada.organizationId}${email ? "-com-email" : ""}`,
      );
      customer = await deps.db.vincularCliente(entrada.organizationId, deps.modo, criado, entrada.actorId);
      if (customer !== criado && email && deps.cliente.definirEmailDoCliente) {
        await deps.cliente.definirEmailDoCliente(customer, email, chaveDoEmail(customer, email));
      }
    } else if (email && deps.cliente.definirEmailDoCliente) {
      // Customer criado antes (pelo "Assinar", sem e-mail): o Checkout pediria o e-mail a quem abriu o link.
      await deps.cliente.definirEmailDoCliente(customer, email, chaveDoEmail(customer, email));
    }

    const validade = validadeDaSessao((deps.agora ?? (() => new Date()))());
    const sessao = await deps.cliente.criarSessaoDeCheckout(
      corpoDaSessaoDeCheckout({
        customer,
        organizationId: entrada.organizationId,
        plano,
        ciclo: entrada.ciclo,
        precoCents,
        urlDeSucesso: urls.sucesso,
        urlDeCancelamento: urls.cancelado,
        termosVersao: entrada.termosVersao,
        expiraEm: validade.expiraEm,
      }),
      `hc-planos-checkout-${entrada.chave ?? randomUUID()}-${validade.janela}`,
    );
    return { ok: true, url: sessao.url, sessaoId: sessao.id };
  } catch (e) {
    if (e instanceof ErroDaStripePlanos) return { ok: false, codigo: "provedor_indisponivel" };
    throw e;
  }
}
