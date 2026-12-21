/**
 * QUAL TEXTO DOS TERMOS VALE PARA UM PAÍS: os dois links (Termos e Privacidade) e a versão que o aceite grava.
 *
 * A regra é o PAÍS, não o idioma do navegador: o contrato muda com o gateway. Estados Unidos assina pela
 * Stripe, em dólar (`provedorPeloPais`, `lib/billing/stripe/provedor.ts`), e aceita o texto em inglês
 * (`/en/legal/terms`, `/en/legal/privacy`, exportados do hipercrm-site para `public/site/en/legal/`). Brasil,
 * qualquer outro país, vazio ou desconhecido seguem com o texto em português, como sempre.
 *
 * As versões identificam o TEXTO aceito: o português continua gravando `VERSAO_DOS_TERMOS` ("2026-10-29"),
 * sem mudança para quem já aceitou; o inglês grava `VERSAO_DOS_TERMOS_EM_INGLES` (idioma + data de vigência
 * do texto em inglês, "Last updated: December 20, 2026"). Mude a data do inglês SEMPRE que o texto em inglês
 * mudar de forma que importe, como se faz com a do português.
 *
 * Módulo puro, sem import de servidor: os componentes cliente (cadastro, boas-vindas, compra) também o usam.
 */
import { VERSAO_DOS_TERMOS } from "./versao-dos-termos";

/** A versão do texto em inglês dos Termos: `en-` + a data em que ele passou a valer. */
export const VERSAO_DOS_TERMOS_EM_INGLES = "en-2026-12-20";

export interface TermosDoPais {
  /** A versão que o aceite grava e que a compra confere. */
  versao: string;
  linkDosTermos: string;
  linkDaPrivacidade: string;
}

const EM_PORTUGUES: TermosDoPais = {
  versao: VERSAO_DOS_TERMOS,
  linkDosTermos: "/legal/terms",
  linkDaPrivacidade: "/legal/privacy",
};

const EM_INGLES: TermosDoPais = {
  versao: VERSAO_DOS_TERMOS_EM_INGLES,
  linkDosTermos: "/en/legal/terms",
  linkDaPrivacidade: "/en/legal/privacy",
};

/** O texto dos Termos que vale para o país da empresa (ISO-3166 alpha-2; nulo ou vazio = Brasil). */
export function termosDoPais(pais: string | null | undefined): TermosDoPais {
  return (pais ?? "").trim().toUpperCase() === "US" ? EM_INGLES : EM_PORTUGUES;
}
