/**
 * Cliente HTTP da Stripe dos PLANOS da Hiperbold (empresas dos EUA, D-253).
 * Domínio `billing_*`; a Stripe do revendedor (`lib/cobranca/provedores/
 * stripe.ts`) é outra. Os dois usam o genérico de `lib/stripe/comum.ts`.
 *
 * - A chave vai SÓ no header `Authorization`: nunca em query string, log,
 *   mensagem de erro ou auditoria. `ErroDaStripePlanos` leva o status HTTP e o
 *   `code` da Stripe, nunca o `message` (que pode ecoar pedaço da chave).
 * - Todo POST leva `Idempotency-Key`; a nova tentativa (429, 5xx, rede) reusa
 *   a MESMA chave. No máximo 2 tentativas: o clique do usuário não espera.
 * - Toda resposta passa por Zod lendo só o que é usado.
 */
import { createHash, randomUUID } from "node:crypto";

import { z } from "zod";

import { emFormulario, STRIPE_API_BASE, STRIPE_VERSION } from "@/lib/stripe/comum";

export class ErroDaStripePlanos extends Error {
  override readonly name = "ErroDaStripePlanos";
  constructor(
    readonly status: number | null,
    readonly codigo: string,
    readonly transitorio: boolean,
  ) {
    super(`stripe ${status ?? "sem_resposta"} ${codigo}`);
  }
}

const TENTATIVAS = 2;
const TEMPO_LIMITE_MS = 20_000;

const corpoDeErro = z.object({ error: z.object({ code: z.string().optional(), type: z.string().optional() }) });

function erroDaResposta(status: number, corpo: unknown): ErroDaStripePlanos {
  const lido = corpoDeErro.safeParse(corpo);
  const codigo = lido.success ? (lido.data.error.code ?? lido.data.error.type) : undefined;
  if (status === 401) return new ErroDaStripePlanos(401, codigo ?? "chave_invalida", false);
  if (status === 429) return new ErroDaStripePlanos(429, codigo ?? "rate_limit", true);
  if (status >= 500) return new ErroDaStripePlanos(status, codigo ?? "provedor_fora", true);
  return new ErroDaStripePlanos(status, codigo ?? "recusado", false);
}

function ler<T>(schema: z.ZodType<T>, dados: unknown): T {
  const lido = schema.safeParse(dados);
  if (!lido.success) throw new ErroDaStripePlanos(200, "resposta_invalida", false);
  return lido.data;
}

const comId = z.object({ id: z.string().regex(/^cus_[A-Za-z0-9]{1,64}$/) });
const comEmail = comId.extend({ email: z.string().nullish() });
const sessao = z.object({ id: z.string().min(1), url: z.string().url() });
/** O id da Checkout Session (`cs_test_...`/`cs_live_...`), conferido antes de entrar na URL. */
export const ID_DA_SESSAO_DE_CHECKOUT = /^cs_(test|live)_[A-Za-z0-9]{1,250}$/;
const estadoDaSessao = z.object({ id: z.string(), status: z.string().nullish() });
const portal = z.object({ url: z.string().url() });

/**
 * Configuração FIXA do portal de cobrança, criada e reusada pelo código. O portal padrão da conta (o do
 * painel da Stripe) pode ter a troca de plano ligada: o cliente trocaria a assinatura de plano pela
 * Stripe, o metadata da assinatura seguiria dizendo o plano antigo e a fatura nova sairia com outro
 * preço, sem passar pelo pedido, pela régua de preço nem pela auditoria daqui. Por isso toda sessão do
 * portal leva `configuration` com `subscription_update` DESLIGADO: só cartão, faturas e cancelar no fim
 * do período. Sem env: a configuração é achada pela marca no metadata (ou criada) por chave, e o id fica
 * em memória por 10 minutos (configuração apagada ou desativada no painel some do cache logo). A
 * listagem é paginada (`starting_after`) até achar a nossa ou acabar. Se a sessão for recusada com a
 * configuração em cache, o id é descartado, relido e a sessão tentada UMA vez de novo. Se não der para
 * garantir a configuração, a sessão NÃO é aberta (falha fechada).
 *
 * Chave restrita (`rk_`): precisa de permissão de leitura E escrita em "Customer portal" (billing portal
 * configurations) na Stripe, além das sessões do portal; sem ela a listagem ou a criação responde 403 e,
 * pela falha fechada, nenhum cliente abre o portal.
 */
export const MARCA_DO_PORTAL = "planos-sem-troca-v1";
export const CONFIGURACAO_DO_PORTAL = {
  name: "Hiperbold: planos (sem troca de plano)",
  metadata: { hiperbold_portal: MARCA_DO_PORTAL },
  features: {
    payment_method_update: { enabled: true },
    invoice_history: { enabled: true },
    subscription_cancel: { enabled: true, mode: "at_period_end" },
    subscription_update: { enabled: false },
  },
} as const;

const configuracaoDoPortal = z.object({
  id: z.string().regex(/^bpc_[A-Za-z0-9]{1,128}$/),
  active: z.boolean(),
  metadata: z.record(z.string(), z.string()).nullish(),
  features: z.object({ subscription_update: z.object({ enabled: z.boolean() }) }),
});
const listaDeConfiguracoes = z.object({ data: z.array(configuracaoDoPortal), has_more: z.boolean().optional().default(false) });

/** Tempo de vida do id da configuração em memória. */
export const VALIDADE_DA_CONFIGURACAO_MS = 10 * 60_000;
/** Teto de páginas da listagem (100 por página): a conta não tem tantas configurações. */
const PAGINAS_DA_LISTAGEM = 20;

function configuracaoServe(c: z.infer<typeof configuracaoDoPortal>): boolean {
  return c.active && c.metadata?.hiperbold_portal === MARCA_DO_PORTAL && c.features.subscription_update.enabled === false;
}

/** Id da configuração por chave (teste e produção têm ids diferentes). Falha não fica em cache. */
const configuracoesDoPortal = new Map<string, { id: Promise<string>; ate: number }>();
const idDoCliente = z.union([z.string(), z.object({ id: z.string() })]).transform((c) => (typeof c === "string" ? c : c.id));

export const assinaturaDaStripeSchema = z.object({
  id: z.string().regex(/^sub_[A-Za-z0-9]{1,128}$/),
  customer: idDoCliente,
  status: z.string(),
  cancel_at_period_end: z.boolean(),
  cancel_at: z.number().nullish(),
  metadata: z.record(z.string(), z.string()).nullish(),
  items: z.object({
    data: z
      .array(z.object({ current_period_start: z.number(), current_period_end: z.number() }))
      .min(1),
  }),
});
export type AssinaturaDaStripe = z.infer<typeof assinaturaDaStripeSchema>;

/** A cobrança relida no reembolso e na disputa: só o que liga à fatura e o total reembolsado (acumulado). */
export const cobrancaDaStripeSchema = z.object({
  id: z.string().regex(/^(ch|py)_[A-Za-z0-9]{1,128}$/),
  customer: idDoCliente.nullish(),
  payment_intent: z
    .union([z.string(), z.object({ id: z.string() })])
    .transform((p) => (typeof p === "string" ? p : p.id))
    .nullish(),
  amount: z.number().int(),
  amount_refunded: z.number().int(),
  currency: z.string(),
});
export type CobrancaDaStripe = z.infer<typeof cobrancaDaStripeSchema>;

const pagamentosDaFatura = z.object({
  data: z.array(z.object({ invoice: z.union([z.string(), z.object({ id: z.string() })]).transform((i) => (typeof i === "string" ? i : i.id)), status: z.string() })),
});

export interface DependenciasDoClienteStripe {
  chave: string;
  fetch?: typeof fetch;
  novaChaveDeIdempotencia?: () => string;
  /** Relógio do cache da configuração do portal (testes). */
  agora?: () => number;
}

/**
 * Limites de UMA chamada, para quem tem orçamento de tempo próprio (a conciliação). Sem eles valem os padrões
 * (20 s por tentativa, 2 tentativas), que são os do webhook.
 */
export interface OpcoesDaChamadaStripe {
  tempoLimiteMs?: number;
  tentativas?: number;
}

export interface ClienteStripePlanos {
  /** Sem e-mail: quem o grava é `definirEmailDoCliente`, senão o corpo mudaria com a mesma chave. */
  criarCliente(dados: { organizationId: string; nome: string }, chaveDeIdempotencia: string): Promise<string>;
  /**
   * Grava o e-mail no customer, lendo antes o que ele tem (`GET /customers/{id}`). Por padrão só preenche o vazio;
   * com `substituir`, troca o que for diferente. Devolve se gravou. Só o link de pagamento usa, para o Checkout não pedir (e gravar)
   * o e-mail de quem abriu o link. Cada gravação leva chave de idempotência nova: uma chave por e-mail faria a
   * Stripe devolver a resposta guardada (24 h) na volta a um e-mail anterior, sem gravar nada.
   */
  definirEmailDoCliente(customer: string, email: string, opcoes: { substituir: boolean }): Promise<boolean>;
  criarSessaoDeCheckout(corpo: Record<string, unknown>, chaveDeIdempotencia: string): Promise<{ id: string; url: string }>;
  criarSessaoDoPortal(customer: string, urlDeVolta: string): Promise<string>;
  lerAssinatura(id: string, opcoes?: OpcoesDaChamadaStripe): Promise<AssinaturaDaStripe>;
  lerCobranca(id: string): Promise<CobrancaDaStripe>;
  faturaDoPagamento(paymentIntent: string): Promise<string | null>;
  /** Cancela a assinatura na hora (`DELETE /subscriptions/{id}`): o corte do estorno total (D-086). */
  cancelarAssinatura(id: string, opcoes?: OpcoesDaChamadaStripe): Promise<void>;
  /**
   * Expira a Checkout Session (`POST /checkout/sessions/{id}/expire`, 1268/D-254): depois disso ela não aceita
   * pagamento. Sessão que já não estava aberta (a Stripe recusa com 4xx) é relida: `expirada` ou `concluida`
   * (já paga). Qualquer outro desfecho lança: quem chama trata como "ainda pagável".
   */
  expirarSessaoDeCheckout(id: string): Promise<"expirada" | "concluida">;
}

/** Link da Stripe que vira redirect: só https. Resposta adulterada com `javascript:` nunca chega à tela. */
export function linkHttpsOuNulo(u: string): string | null {
  if (!URL.canParse(u)) return null;
  return new URL(u).protocol === "https:" ? u : null;
}

export function criarClienteStripePlanos(dep: DependenciasDoClienteStripe): ClienteStripePlanos {
  const buscar = dep.fetch ?? fetch;
  const novaChave = dep.novaChaveDeIdempotencia ?? randomUUID;
  const agora = dep.agora ?? Date.now;

  async function chamar(
    metodo: "GET" | "POST" | "DELETE",
    caminho: string,
    corpo?: Record<string, unknown>,
    chaveDeIdempotencia?: string,
    opcoes: OpcoesDaChamadaStripe = {},
  ): Promise<unknown> {
    const tempoLimite = Math.max(1, Math.floor(opcoes.tempoLimiteMs ?? TEMPO_LIMITE_MS));
    const tentativas = Math.max(1, Math.floor(opcoes.tentativas ?? TENTATIVAS));
    const headers: Record<string, string> = {
      authorization: `Bearer ${dep.chave}`,
      "stripe-version": STRIPE_VERSION,
    };
    let body: string | undefined;
    if (metodo === "POST") {
      headers["content-type"] = "application/x-www-form-urlencoded";
      headers["idempotency-key"] = chaveDeIdempotencia ?? novaChave();
      body = emFormulario(corpo ?? {});
    }
    for (let tentativa = 1; ; tentativa += 1) {
      let erro: ErroDaStripePlanos;
      try {
        const r = await buscar(`${STRIPE_API_BASE}${caminho}`, {
          method: metodo,
          headers,
          body,
          cache: "no-store",
          signal: AbortSignal.timeout(tempoLimite),
        });
        if (r.ok) {
          return await r.json().catch(() => {
            throw new ErroDaStripePlanos(r.status, "resposta_invalida", false);
          });
        }
        erro = erroDaResposta(r.status, await r.json().catch(() => null));
      } catch (e) {
        if (e instanceof ErroDaStripePlanos) throw e;
        erro = new ErroDaStripePlanos(null, "sem_resposta", true);
      }
      if (!(erro.transitorio && tentativa < tentativas)) throw erro;
    }
  }

  async function buscarOuCriarConfiguracao(): Promise<string> {
    let depois: string | null = null;
    for (let pagina = 0; pagina < PAGINAS_DA_LISTAGEM; pagina += 1) {
      const cursor: string = depois ? `&starting_after=${encodeURIComponent(depois)}` : "";
      const lista = ler(listaDeConfiguracoes, await chamar("GET", `/billing_portal/configurations?active=true&limit=100${cursor}`));
      const existente = lista.data.find(configuracaoServe);
      if (existente) return existente.id;
      const ultima = lista.data.at(-1);
      if (!lista.has_more || !ultima) break;
      depois = ultima.id;
    }
    const criada = ler(configuracaoDoPortal, await chamar("POST", "/billing_portal/configurations", CONFIGURACAO_DO_PORTAL));
    // Resposta que não confirma a troca de plano desligada não abre portal nenhum.
    if (!configuracaoServe(criada)) throw new ErroDaStripePlanos(200, "resposta_invalida", false);
    return criada.id;
  }

  const chaveDoCache = createHash("sha256").update(dep.chave).digest("hex");

  function garantirConfiguracaoDoPortal(): Promise<string> {
    const guardada = configuracoesDoPortal.get(chaveDoCache);
    if (guardada && guardada.ate > agora()) return guardada.id;
    const entrada = { id: buscarOuCriarConfiguracao(), ate: agora() + VALIDADE_DA_CONFIGURACAO_MS };
    configuracoesDoPortal.set(chaveDoCache, entrada);
    entrada.id.catch(() => {
      if (configuracoesDoPortal.get(chaveDoCache) === entrada) configuracoesDoPortal.delete(chaveDoCache);
    });
    return entrada.id;
  }

  function abrirSessaoDoPortal(customer: string, urlDeVolta: string, configuration: string): Promise<unknown> {
    return chamar("POST", "/billing_portal/sessions", { customer, return_url: urlDeVolta, configuration });
  }

  return {
    async criarCliente({ organizationId, nome }, chaveDeIdempotencia) {
      const r = ler(
        comId,
        await chamar(
          "POST",
          "/customers",
          { name: nome.slice(0, 200), metadata: { organization_id: organizationId } },
          chaveDeIdempotencia,
        ),
      );
      return r.id;
    },
    async definirEmailDoCliente(customer, email, { substituir }) {
      if (!/^cus_[A-Za-z0-9]{1,64}$/.test(customer)) throw new ErroDaStripePlanos(null, "customer_invalido", false);
      const atual = ler(comEmail, await chamar("GET", `/customers/${customer}`));
      const gravado = atual.email?.trim().toLowerCase() ?? "";
      if (gravado !== "" && (!substituir || gravado === email.trim().toLowerCase())) return false;
      // Inteiro, nunca cortado: e-mail cortado é o endereço de outra pessoa.
      ler(comId, await chamar("POST", `/customers/${customer}`, { email }));
      return true;
    },
    async criarSessaoDeCheckout(corpo, chaveDeIdempotencia) {
      const r = ler(sessao, await chamar("POST", "/checkout/sessions", corpo, chaveDeIdempotencia));
      const url = linkHttpsOuNulo(r.url);
      if (!url) throw new ErroDaStripePlanos(200, "resposta_invalida", false);
      return { id: r.id, url };
    },
    async criarSessaoDoPortal(customer, urlDeVolta) {
      // Falha ao garantir a configuração sobe direto (falha fechada), sem nova tentativa aqui.
      const configuration = await garantirConfiguracaoDoPortal();
      let resposta: unknown;
      try {
        resposta = await abrirSessaoDoPortal(customer, urlDeVolta, configuration);
      } catch (e) {
        // Recusa definitiva da SESSÃO com a configuração em cache (apagada ou desativada no painel):
        // descarta o id, relê e tenta UMA vez. Erro transitório já teve a nova tentativa do `chamar`.
        if (!(e instanceof ErroDaStripePlanos) || e.transitorio || e.status === null) throw e;
        configuracoesDoPortal.delete(chaveDoCache);
        resposta = await abrirSessaoDoPortal(customer, urlDeVolta, await garantirConfiguracaoDoPortal());
      }
      const r = ler(portal, resposta);
      const url = linkHttpsOuNulo(r.url);
      if (!url) throw new ErroDaStripePlanos(200, "resposta_invalida", false);
      return url;
    },
    async lerAssinatura(id, opcoes) {
      if (!/^sub_[A-Za-z0-9]{1,128}$/.test(id)) throw new ErroDaStripePlanos(null, "id_invalido", false);
      return ler(assinaturaDaStripeSchema, await chamar("GET", `/subscriptions/${id}`, undefined, undefined, opcoes));
    },
    async lerCobranca(id) {
      if (!/^(ch|py)_[A-Za-z0-9]{1,128}$/.test(id)) throw new ErroDaStripePlanos(null, "id_invalido", false);
      return ler(cobrancaDaStripeSchema, await chamar("GET", `/charges/${id}`));
    },
    async faturaDoPagamento(paymentIntent) {
      if (!/^pi_[A-Za-z0-9]{1,128}$/.test(paymentIntent)) throw new ErroDaStripePlanos(null, "id_invalido", false);
      const r = ler(
        pagamentosDaFatura,
        await chamar("GET", `/invoice_payments?${new URLSearchParams({ "payment[type]": "payment_intent", "payment[payment_intent]": paymentIntent, limit: "10" })}`),
      );
      const fatura = r.data.find((p) => p.status === "paid")?.invoice ?? null;
      return fatura && /^in_[A-Za-z0-9]{1,128}$/.test(fatura) ? fatura : null;
    },
    async cancelarAssinatura(id, opcoes) {
      if (!/^sub_[A-Za-z0-9]{1,128}$/.test(id)) throw new ErroDaStripePlanos(null, "id_invalido", false);
      // Cancelamento imediato, sem fatura de acerto nem crédito proporcional (os padrões da Stripe).
      await chamar("DELETE", `/subscriptions/${id}`, undefined, undefined, opcoes);
    },
    async expirarSessaoDeCheckout(id) {
      if (!ID_DA_SESSAO_DE_CHECKOUT.test(id)) throw new ErroDaStripePlanos(null, "id_invalido", false);
      try {
        // Chave nova por chamada (a nova tentativa interna reusa a mesma): a Stripe guarda até o 5xx sob a chave,
        // e uma chave fixa prenderia a troca de país até a sessão vencer. O expire já é idempotente por si.
        const r = ler(estadoDaSessao, await chamar("POST", `/checkout/sessions/${id}/expire`, {}));
        if (r.status === "expired") return "expirada";
      } catch (e) {
        // Só a recusa definitiva da Stripe (sessão que já não está aberta) cai na releitura.
        if (!(e instanceof ErroDaStripePlanos) || e.transitorio || e.status === null || e.status === 200) throw e;
      }
      const lida = ler(estadoDaSessao, await chamar("GET", `/checkout/sessions/${id}`));
      if (lida.status === "expired") return "expirada";
      if (lida.status === "complete") return "concluida";
      throw new ErroDaStripePlanos(200, "sessao_ainda_aberta", false);
    },
  };
}
