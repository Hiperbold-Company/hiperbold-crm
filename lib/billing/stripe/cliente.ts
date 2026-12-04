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
const sessao = z.object({ id: z.string().min(1), url: z.string().url() });
const portal = z.object({ url: z.string().url() });

/**
 * Configuração FIXA do portal de cobrança, criada e reusada pelo código. O portal padrão da conta (o do
 * painel da Stripe) pode ter a troca de plano ligada: o cliente trocaria a assinatura de plano pela
 * Stripe, o metadata da assinatura seguiria dizendo o plano antigo e a fatura nova sairia com outro
 * preço, sem passar pelo pedido, pela régua de preço nem pela auditoria daqui. Por isso toda sessão do
 * portal leva `configuration` com `subscription_update` DESLIGADO: só cartão, faturas e cancelar no fim
 * do período. Sem env: a configuração é achada pela marca no metadata (ou criada) por chave, e o id fica
 * em memória. Se não der para garantir a configuração, a sessão NÃO é aberta (falha fechada).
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
const listaDeConfiguracoes = z.object({ data: z.array(configuracaoDoPortal) });

function configuracaoServe(c: z.infer<typeof configuracaoDoPortal>): boolean {
  return c.active && c.metadata?.hiperbold_portal === MARCA_DO_PORTAL && c.features.subscription_update.enabled === false;
}

/** Id da configuração por chave (teste e produção têm ids diferentes). Falha não fica em cache. */
const configuracoesDoPortal = new Map<string, Promise<string>>();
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

export interface DependenciasDoClienteStripe {
  chave: string;
  fetch?: typeof fetch;
  novaChaveDeIdempotencia?: () => string;
}

export interface ClienteStripePlanos {
  criarCliente(dados: { organizationId: string; nome: string }, chaveDeIdempotencia: string): Promise<string>;
  criarSessaoDeCheckout(corpo: Record<string, unknown>, chaveDeIdempotencia: string): Promise<{ id: string; url: string }>;
  criarSessaoDoPortal(customer: string, urlDeVolta: string): Promise<string>;
  lerAssinatura(id: string): Promise<AssinaturaDaStripe>;
}

/** Link da Stripe que vira redirect: só https. Resposta adulterada com `javascript:` nunca chega à tela. */
export function linkHttpsOuNulo(u: string): string | null {
  if (!URL.canParse(u)) return null;
  return new URL(u).protocol === "https:" ? u : null;
}

export function criarClienteStripePlanos(dep: DependenciasDoClienteStripe): ClienteStripePlanos {
  const buscar = dep.fetch ?? fetch;
  const novaChave = dep.novaChaveDeIdempotencia ?? randomUUID;

  async function chamar(
    metodo: "GET" | "POST",
    caminho: string,
    corpo?: Record<string, unknown>,
    chaveDeIdempotencia?: string,
  ): Promise<unknown> {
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
          signal: AbortSignal.timeout(TEMPO_LIMITE_MS),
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
      if (!(erro.transitorio && tentativa < TENTATIVAS)) throw erro;
    }
  }

  async function buscarOuCriarConfiguracao(): Promise<string> {
    const lista = ler(listaDeConfiguracoes, await chamar("GET", "/billing_portal/configurations?active=true&limit=100"));
    const existente = lista.data.find(configuracaoServe);
    if (existente) return existente.id;
    const criada = ler(configuracaoDoPortal, await chamar("POST", "/billing_portal/configurations", CONFIGURACAO_DO_PORTAL));
    // Resposta que não confirma a troca de plano desligada não abre portal nenhum.
    if (!configuracaoServe(criada)) throw new ErroDaStripePlanos(200, "resposta_invalida", false);
    return criada.id;
  }

  function garantirConfiguracaoDoPortal(): Promise<string> {
    const chaveDoCache = createHash("sha256").update(dep.chave).digest("hex");
    let id = configuracoesDoPortal.get(chaveDoCache);
    if (!id) {
      id = buscarOuCriarConfiguracao();
      configuracoesDoPortal.set(chaveDoCache, id);
      id.catch(() => configuracoesDoPortal.delete(chaveDoCache));
    }
    return id;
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
    async criarSessaoDeCheckout(corpo, chaveDeIdempotencia) {
      const r = ler(sessao, await chamar("POST", "/checkout/sessions", corpo, chaveDeIdempotencia));
      const url = linkHttpsOuNulo(r.url);
      if (!url) throw new ErroDaStripePlanos(200, "resposta_invalida", false);
      return { id: r.id, url };
    },
    async criarSessaoDoPortal(customer, urlDeVolta) {
      const configuration = await garantirConfiguracaoDoPortal();
      const r = ler(portal, await chamar("POST", "/billing_portal/sessions", { customer, return_url: urlDeVolta, configuration }));
      const url = linkHttpsOuNulo(r.url);
      if (!url) throw new ErroDaStripePlanos(200, "resposta_invalida", false);
      return url;
    },
    async lerAssinatura(id) {
      if (!/^sub_[A-Za-z0-9]{1,128}$/.test(id)) throw new ErroDaStripePlanos(null, "id_invalido", false);
      return ler(assinaturaDaStripeSchema, await chamar("GET", `/subscriptions/${id}`));
    },
  };
}
