/**
 * O preço que o seletor "Trocar plano" do admin da plataforma mostra para cada
 * plano, NA MOEDA EM QUE A EMPRESA É COBRADA.
 *
 * Antes o seletor escrevia sempre o preço em real (`price_monthly_cents`), e a
 * empresa americana, que assina pela Stripe em dólar, aparecia com "Pro ·
 * R$ 197,00", um número que ela nunca paga. Quem decide a moeda é o MESMO
 * provedor que cobra (`provedorDosPlanos`: contrato vivo primeiro, país depois),
 * nunca `organizations.currency`, que é a moeda dos negócios da empresa.
 *
 * Plano sem preço em dólar (o "ilimitado", concedido à mão) não some do
 * seletor numa empresa cobrada em dólar: aparece como "sem preço em dólar",
 * para o admin continuar podendo concedê-lo.
 *
 * Pura e sem import de servidor: o client component da aba usa direto.
 */
import { formatCents, formatCentsBRL } from "@/lib/money";
import {
  asaasViva,
  paisNormalizado,
  provedorDosPlanos,
  stripeViva,
  type ContratoDoProvedor,
  type ProvedorDosPlanos,
} from "@/lib/billing/stripe/provedor";

export interface CobrancaDoSeletor {
  provedor: ProvedorDosPlanos;
  moeda: "BRL" | "USD";
  /** `assinatura`: o contrato vivo decidiu, e o país não importa. `pais`: não há assinatura viva. */
  motivo: "assinatura" | "pais";
  /** País normalizado (vazio é Brasil). */
  pais: string;
}

export function cobrancaDoSeletor(
  pais: string | null | undefined,
  contrato: ContratoDoProvedor | null | undefined,
): CobrancaDoSeletor {
  const provedor = provedorDosPlanos(pais, contrato);
  const motivo = stripeViva(contrato) || asaasViva(contrato) ? "assinatura" : "pais";
  return { provedor, moeda: provedor === "stripe" ? "USD" : "BRL", motivo, pais: paisNormalizado(pais) };
}

export interface PlanoDoSeletor {
  price_monthly_cents: number;
  price_monthly_usd_cents: number | null;
}

export type PrecoNoSeletor = { tipo: "preco"; texto: string } | { tipo: "sem_preco_em_dolar" };

export function precoNoSeletor(plano: PlanoDoSeletor, provedor: ProvedorDosPlanos): PrecoNoSeletor {
  if (provedor === "stripe") {
    const usd = plano.price_monthly_usd_cents;
    return typeof usd === "number"
      ? { tipo: "preco", texto: formatCents(usd, "USD") }
      : { tipo: "sem_preco_em_dolar" };
  }
  return { tipo: "preco", texto: formatCentsBRL(plano.price_monthly_cents) };
}
