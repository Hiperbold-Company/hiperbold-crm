/**
 * O idioma e o valor da página `/pagar/<código>`. A página fala o idioma do PAÍS da empresa (Gilson, EUA →
 * inglês), não o do navegador de quem abriu: o link é mandado à empresa, e quem paga é dela. Sem empresa
 * (link inválido), quem decide é o navegador.
 */
import type { CicloStripe } from "@/lib/billing/stripe/checkout";
import { IDIOMA_PADRAO, idiomaDoTexto, parseAcceptLanguage, type Idioma } from "@/lib/i18n/idiomas";
import { perfilDoPais } from "@/lib/legal/perfil-do-pais";

export function idiomaDaEmpresa(pais: string | null | undefined): Idioma {
  return idiomaDoTexto(perfilDoPais(pais).idioma);
}

/**
 * Sem empresa (link inválido, volta do Checkout): o `Accept-Language` do navegador. Não passa por
 * `idiomaDaTela`, que pinta inglês e espanhol em português: quem paga pelo link da empresa dos EUA lê inglês.
 */
export function idiomaDoNavegador(acceptLanguage: string | null | undefined): Idioma {
  return parseAcceptLanguage(acceptLanguage) ?? IDIOMA_PADRAO;
}

const TAG: Record<string, string> = { "pt-BR": "pt-BR", en: "en-US", es: "es" };

export function valorFormatado(centavos: number, idioma: Idioma): string {
  return new Intl.NumberFormat(TAG[idioma] ?? "en-US", { style: "currency", currency: "USD" }).format(centavos / 100);
}

/** O rótulo do ciclo, em português (chave do dicionário). */
export const ROTULO_DO_CICLO: Record<CicloStripe, string> = {
  monthly: "por mês",
  semiannual: "por semestre",
  yearly: "por ano",
};
