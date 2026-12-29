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
import { randomUUID } from "node:crypto";

import type { ModoDaChaveStripe } from "@/lib/stripe/comum";

import { logger } from "@/lib/logger";

import { ErroDaStripePlanos, type ClienteStripePlanos } from "./cliente";
import { IMPEDIMENTO_CHECKOUT_STRIPE_ABERTO, IMPEDIMENTO_CHECKOUT_STRIPE_PAGO } from "./impedimento";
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

/**
 * A conta da Stripe é do Brasil, e nela só passam Visa e Mastercard, emitidos em qualquer país (Amex e Discover
 * são recusados). Em inglês porque o Checkout abre em `locale: "en"`. As telas do CRM dizem o mesmo antes.
 */
export const AVISO_DE_BANDEIRAS = "We accept Visa and Mastercard only (credit or debit). American Express and Discover are not accepted.";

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
    custom_text: { submit: { message: AVISO_DE_BANDEIRAS } },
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
  /** `fn_billing_impedimento_de_troca_de_gateway`: período pago vigente, pedido do Asaas em aberto ou checkout aberto. */
  lerImpedimento(organizationId: string): Promise<string | null>;
  lerCliente(organizationId: string, modo: ModoDaChaveStripe): Promise<string | null>;
  vincularCliente(organizationId: string, modo: ModoDaChaveStripe, customer: string, actorId: string): Promise<string>;
  nomeDaOrganizacao(organizationId: string): Promise<string>;
  /**
   * `fn_billing_stripe_registrar_sessao_checkout` (1268, D-254): sob a trava `billing_assinatura:<org>`, relê o
   * impedimento (menos `checkout_stripe_aberto`) e o país e grava a sessão. Devolve `registrada` ou o código da
   * recusa (`assinatura_viva`, `periodo_pago_vigente`, `pedido_de_assinatura_aberto`, `provedor_diferente`).
   */
  registrarSessaoDeCheckout(
    organizationId: string,
    modo: ModoDaChaveStripe,
    sessaoId: string,
    expiraEm: Date,
    actorId: string,
  ): Promise<string>;
  /** `fn_billing_stripe_encerrar_sessao_checkout` (1268): só depois de a Stripe confirmar a sessão expirada. */
  encerrarSessaoDeCheckout(organizationId: string, sessaoId: string): Promise<void>;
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
     * O e-mail do customer na Stripe (link de pagamento: o de cobrança do link ou o do admin mais antigo da
     * EMPRESA, nunca o de quem abriu o link). Ausente, segue como o "Assinar": a Stripe pede no Checkout.
     */
    email?: string | null;
    /** `true`: troca o e-mail que a Stripe já tiver. Senão, só preenche o customer que não tem nenhum. */
    substituirEmail?: boolean;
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
  // Stripe somaria outra cobrança por cima. Mesma régua do Asaas, no banco. Outra sessão de checkout da Stripe
  // aberta não impede (mesmo gateway): quem voltou do checkout pode clicar "Assinar" de novo.
  const impedimento = await deps.db.lerImpedimento(entrada.organizationId);
  // Checkout da Stripe já pago (1268): a assinatura está a caminho pelo webhook, como uma assinatura viva.
  if (impedimento === IMPEDIMENTO_CHECKOUT_STRIPE_PAGO) return { ok: false, codigo: "assinatura_ativa" };
  if (impedimento !== null && impedimento !== IMPEDIMENTO_CHECKOUT_STRIPE_ABERTO) {
    return { ok: false, codigo: "periodo_ou_cobranca_em_aberto" };
  }

  try {
    let customer = await deps.db.lerCliente(entrada.organizationId, deps.modo);
    if (!customer) {
      const criado = await deps.cliente.criarCliente(
        { organizationId: entrada.organizationId, nome: await deps.db.nomeDaOrganizacao(entrada.organizationId) },
        // Determinística: dois cliques simultâneos não criam dois customers na Stripe. O e-mail fica FORA da criação:
        // com ele o corpo mudaria a cada troca, e a Stripe recusa a mesma chave com outro corpo.
        `hc-planos-cliente-${deps.modo}-${entrada.organizationId}`,
      );
      customer = await deps.db.vincularCliente(entrada.organizationId, deps.modo, criado, entrada.actorId);
    }
    // Antes da sessão: sem e-mail no customer, o Checkout o pediria a quem abriu o link. Falhou, não abre a sessão.
    if (entrada.email) {
      await deps.cliente.definirEmailDoCliente(customer, entrada.email, { substituir: entrada.substituirEmail ?? false });
    }

    const validade = validadeDaSessao((deps.agora ?? (() => new Date()))());
    const corpo = corpoDaSessaoDeCheckout({
      customer,
      organizationId: entrada.organizationId,
      plano,
      ciclo: entrada.ciclo,
      precoCents,
      urlDeSucesso: urls.sucesso,
      urlDeCancelamento: urls.cancelado,
      termosVersao: entrada.termosVersao,
      expiraEm: validade.expiraEm,
    });

    // 1268 (D-254): a sessão segue pagável até expirar, e a trava de troca de gateway só a enxerga gravada. A
    // verificação e a gravação são uma chamada só, sob a trava do banco; URL de sessão não gravada nunca sai.
    // A mesma chave na mesma janela devolve a MESMA sessão, inclusive a que já expiramos (`sessao_encerrada`):
    // aí cria outra com chave nova, numa tentativa só.
    let chave = `hc-planos-checkout-${entrada.chave ?? randomUUID()}-${validade.janela}`;
    for (let tentativa = 1; ; tentativa += 1) {
      const sessao = await deps.cliente.criarSessaoDeCheckout(corpo, chave);
      let registro: string;
      try {
        registro = await deps.db.registrarSessaoDeCheckout(
          entrada.organizationId,
          deps.modo,
          sessao.id,
          new Date(validade.expiraEm * 1000),
          entrada.actorId,
        );
      } catch (e) {
        await descartarSessao(deps, entrada.organizationId, sessao.id);
        throw e;
      }
      if (registro === "registrada") return { ok: true, url: sessao.url, sessaoId: sessao.id };
      if (registro === "sessao_encerrada") {
        // A sessão devolvida já está expirada na Stripe e encerrada no banco: nada a descartar.
        if (tentativa < 2) {
          chave = `hc-planos-checkout-${randomUUID()}-${validade.janela}`;
          continue;
        }
        return { ok: false, codigo: "provedor_indisponivel" };
      }
      await descartarSessao(deps, entrada.organizationId, sessao.id);
      if (registro === "assinatura_viva" || registro === IMPEDIMENTO_CHECKOUT_STRIPE_PAGO) return { ok: false, codigo: "assinatura_ativa" };
      // O país mudou entre a leitura e a gravação: a próxima tentativa já cai no portão do provedor.
      if (registro === "provedor_diferente") return { ok: false, codigo: "provedor_indisponivel" };
      return { ok: false, codigo: "periodo_ou_cobranca_em_aberto" };
    }
  } catch (e) {
    if (e instanceof ErroDaStripePlanos) return { ok: false, codigo: "provedor_indisponivel" };
    throw e;
  }
}

/**
 * A sessão recém-criada que não pôde ser entregue: expira na Stripe e, confirmado, encerra no banco (se já
 * estava gravada). Melhor esforço: a falha aqui não troca a resposta de quem chamou; a sessão não gravada
 * expira sozinha em 31 a 41 min.
 */
async function descartarSessao(deps: DependenciasDoCheckout, organizationId: string, sessaoId: string): Promise<void> {
  try {
    const desfecho = await deps.cliente.expirarSessaoDeCheckout(sessaoId);
    if (desfecho === "expirada") {
      await deps.db.encerrarSessaoDeCheckout(organizationId, sessaoId);
      return;
    }
    // Paga no segundo entre criar e gravar: o webhook a aplica como qualquer outra compra; fica o rastro no log.
    logger.warn("stripe_checkout_descartado_ja_pago", { organizationId, sessaoId });
  } catch (e) {
    logger.warn("stripe_checkout_descartar_falhou", { organizationId, sessaoId, codigo: codigoDoErro(e) });
  }
}

/** Só o código e o status do erro, nunca a mensagem (a da Stripe pode ecoar pedaço da chave). */
export function codigoDoErro(e: unknown): string {
  if (e instanceof ErroDaStripePlanos) return `stripe_${e.status ?? "sem_resposta"}_${e.codigo}`;
  if (e instanceof Error) return e.message.slice(0, 80);
  return "desconhecido";
}
