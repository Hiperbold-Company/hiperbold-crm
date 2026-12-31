/**
 * Assinatura que não terminou (nem cancelada nem suspensa): o mesmo critério de `fn_exclusao_programar` (migration
 * 1325), que recusa programar a exclusão sem a confirmação do admin. Sem contrato não há assinatura valendo.
 */
export type AssinaturaValendo = "ativa" | "avaliacao" | "atrasada";

/** O que a tela diz ao admin; passa por `t()`. */
export const TEXTO_DA_ASSINATURA_VALENDO: Record<AssinaturaValendo, string> = {
  ativa: "A assinatura desta empresa está em dia.",
  avaliacao: "Esta empresa está no período de avaliação.",
  atrasada: "Esta empresa está com o pagamento atrasado, mas a assinatura ainda vale.",
};

export function assinaturaValendo(status: string | null | undefined): AssinaturaValendo | null {
  return status === "ativa" || status === "avaliacao" || status === "atrasada" ? status : null;
}
