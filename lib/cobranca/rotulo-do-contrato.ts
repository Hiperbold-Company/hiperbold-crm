/**
 * O status de `billing_contracts` na lista de empresas do dono. Mesmos textos da aba Plano do tenant
 * (`rotuloDoStatusDoContrato`); sem contrato, a empresa é "Isenta".
 * Cor: ativa verde, avaliação âmbar, atrasada/suspensa/cancelada vermelho, isenta neutro.
 */
export type TomDoContrato = "sucesso" | "alerta" | "erro" | "neutro";

const ROTULO: Record<string, string> = {
  avaliacao: "Em avaliação",
  ativa: "Ativa",
  atrasada: "Atrasada",
  suspensa: "Suspensa",
  cancelada: "Cancelada",
  isenta: "Isenta",
};

const TOM: Record<string, TomDoContrato> = {
  avaliacao: "alerta",
  ativa: "sucesso",
  atrasada: "erro",
  suspensa: "erro",
  cancelada: "erro",
  isenta: "neutro",
};

/** Chave de `t()`; valor fora do vocabulário aparece cru, como na aba Plano. */
export const rotuloDoContratoNaLista = (estado: string): string => ROTULO[estado] ?? estado;
export const tomDoContratoNaLista = (estado: string): TomDoContrato => TOM[estado] ?? "neutro";
