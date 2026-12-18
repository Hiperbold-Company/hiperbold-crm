/**
 * Quem cobra os planos da Hiperbold de uma organização (D-253). A tela não
 * decide: ela recebe o provedor que esta função escolheu no servidor.
 *
 * O CONTRATO vem antes do país: quem tem assinatura viva continua no gateway
 * dela (Stripe: `stripe_subscription_id` sem `stripe_assinatura_encerrada_em`;
 * Asaas: `asaas_subscription_id` sem `asaas_assinatura_encerrada_em`). Só sem
 * assinatura viva vale o país: Estados Unidos assina pela Stripe, em dólar;
 * Brasil, qualquer outro país, vazio ou desconhecido seguem no Asaas. Sem isso,
 * quem assinou pela Stripe e trocou o país para BR perdia o portal da Stripe e
 * o Asaas aceitava uma segunda assinatura (cobrança em dobro).
 */
export type ProvedorDosPlanos = "asaas" | "stripe";

/** A recusa da assinatura pelo Asaas para quem é da Stripe (ação e `iniciarCompra`). pt-BR; a tela traduz. */
export const MENSAGEM_ASSINATURA_PELA_STRIPE =
  "A assinatura desta empresa é pela Stripe. Abra Meu plano para assinar ou gerenciar o pagamento.";

/** A recusa da troca de país com assinatura viva (Configurações › Empresa, API, MCP, boas-vindas e painel da plataforma). pt-BR; quem chama traduz. */
export const MENSAGEM_PAIS_COM_ASSINATURA_VIVA =
  "Esta empresa tem uma assinatura ativa, um período pago em vigor ou uma cobrança em aberto. Para mudar de país, cancele a assinatura atual, troque o país e assine de novo na moeda do país novo.";

/**
 * Há um checkout da Stripe aberto que não deu para encerrar agora (a Stripe não respondeu, chave ausente ou de
 * outro modo), 1268/D-254: a troca de país e o pedido de assinatura do Asaas esperam. pt-BR; quem chama traduz.
 */
export const MENSAGEM_CHECKOUT_STRIPE_ABERTO = "Há um pagamento aberto pela Stripe. Tente de novo em alguns minutos.";

/** A recusa do checkout da Stripe com período pago vigente ou pedido do Asaas em aberto. pt-BR; a rota traduz. */
export const MENSAGEM_PERIODO_OU_COBRANCA_EM_ABERTO =
  "Sua empresa tem um período pago em vigor ou uma cobrança em aberto. Assine pela Stripe quando o período acabar, ou fale com o suporte.";

/** As colunas do contrato que dizem se há assinatura viva, e em qual gateway. */
export interface ContratoDoProvedor {
  stripeSubscriptionId: string | null;
  stripeEncerradaEm: string | null;
  asaasSubscriptionId: string | null;
  asaasEncerradaEm: string | null;
}

export function stripeViva(c: ContratoDoProvedor | null | undefined): boolean {
  return !!c && c.stripeSubscriptionId !== null && c.stripeEncerradaEm === null;
}

export function asaasViva(c: ContratoDoProvedor | null | undefined): boolean {
  return !!c && c.asaasSubscriptionId !== null && c.asaasEncerradaEm === null;
}

/** Assinatura viva em QUALQUER gateway. */
export function assinaturaVivaEmAlgumGateway(c: ContratoDoProvedor | null | undefined): boolean {
  return stripeViva(c) || asaasViva(c);
}

/** O provedor só pelo país (quando não há assinatura viva). */
export function provedorPeloPais(pais: string | null | undefined): ProvedorDosPlanos {
  return (pais ?? "").trim().toUpperCase() === "US" ? "stripe" : "asaas";
}

/**
 * Contrato primeiro, país depois. As duas vivas ao mesmo tempo (estado que o
 * webhook recusa como `divergente`, mas que pode existir por legado) fica na
 * Stripe: é lá que o portal deixa o cliente cancelar, e o Asaas recusa a
 * segunda compra de qualquer jeito (`billing_ja_tem_assinatura_asaas`).
 */
export function provedorDosPlanos(pais: string | null | undefined, contrato?: ContratoDoProvedor | null): ProvedorDosPlanos {
  if (stripeViva(contrato)) return "stripe";
  if (asaasViva(contrato)) return "asaas";
  return provedorPeloPais(pais);
}

/** País normalizado para comparar troca: vazio e nulo são Brasil (comentário de `organizations.country`). */
export function paisNormalizado(pais: string | null | undefined): string {
  return (pais ?? "").trim().toUpperCase() || "BR";
}
