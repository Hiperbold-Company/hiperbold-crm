import { respostaDePonte } from "@/lib/auth/ponte-de-volta";
import { destinoDoRetornoDoCartao } from "@/lib/billing/asaas/retorno-do-cartao";
import { marcaDaSaida } from "@/lib/branding/saida";

// A volta do cartão (Asaas `callback.successUrl`) chega numa navegação vinda de outro site, onde o cookie de
// sessão `SameSite=Strict` não viaja. Este documento é do nosso origin e segue sozinho para a tela
// autenticada: a mesma ponte de `app/auth/social-return`, já provada em produção para o mesmo problema.
// O destino sai de uma lista fixa (`destinoDoRetornoDoCartao`): o valor de `para` nunca é refletido.
export async function GET(request: Request) {
  const para = new URL(request.url).searchParams.get("para");
  const destino = destinoDoRetornoDoCartao(para);
  const marca = await marcaDaSaida(null);
  // Quem desistiu no Checkout da Stripe não pagou: a ponte não diz "pagamento recebido".
  const desistiu = para === "stripe-cancelado" || para === "stripe-onboarding-cancelado";
  const recado = desistiu ? "Voltando para o CRM…" : "Pagamento recebido, voltando para o CRM…";
  return respostaDePonte(destino, marca.nome, recado);
}
