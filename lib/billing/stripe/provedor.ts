/**
 * Quem cobra os planos da Hiperbold de uma organização (D-253): empresa com
 * país Estados Unidos assina pela Stripe, em dólar; Brasil, qualquer outro
 * país, vazio ou desconhecido seguem no Asaas de sempre. A tela não decide:
 * ela recebe o provedor que esta função escolheu no servidor.
 */
export type ProvedorDosPlanos = "asaas" | "stripe";

export function provedorDosPlanos(pais: string | null | undefined): ProvedorDosPlanos {
  return (pais ?? "").trim().toUpperCase() === "US" ? "stripe" : "asaas";
}
