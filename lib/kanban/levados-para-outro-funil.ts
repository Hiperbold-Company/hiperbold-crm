import { MOTIVO_DA_TRANSFERENCIA } from "@/lib/leads/motivo-da-perda";

/**
 * OS "LEVADOS PARA OUTRO FUNIL" ANTIGOS SAEM DO QUADRO (decisão do dono do
 * produto, 07/12/2026).
 *
 * Até a troca manual de funil passar a mover o MESMO negócio, levar um card para
 * outro funil criava uma cópia no destino e encerrava a origem como PERDIDA com o
 * motivo de sistema `moved_to_another_pipeline`. Essas origens enchiam a coluna
 * de Perdido do funil antigo — e o cabeçalho da coluna as contava — sem serem
 * perda de ninguém: o negócio continua vivo no outro funil.
 *
 * O mesmo motivo ainda nasce pelo `/clone` (integradores), que segue clonando —
 * e essas origens também saem: o negócio delas segue vivo no destino. A
 * automação (`create_or_move_lead`) e o roteador de intenção já não o criam:
 * movem o mesmo negócio.
 *
 * É pergunta de EXIBIÇÃO, como o recorte de encerrados antigos
 * (`recorte-de-encerrados.ts`): a linha continua no banco, na linha do tempo e
 * nos relatórios que já a tratam à parte (`fn_attendant_metrics` exclui o
 * motivo). Nada aqui apaga, arquiva ou mexe em `status`.
 *
 * Só sai o negócio PERDIDO com esse motivo: um aberto que alguém reabriu depois
 * da troca fica. E o negócio que o link pediu (`?lead=`) fica, para o dossiê dele
 * abrir — a mesma exceção do recorte de encerrados.
 */
export function ocultaLevadosParaOutroFunil<
  T extends { id: string; status?: string | null; lost_reason?: string | null },
>(leads: readonly T[], leadPedido: string | null = null): T[] {
  return leads.filter(
    (lead) =>
      lead.id === leadPedido ||
      !(lead.status === "lost" && lead.lost_reason === MOTIVO_DA_TRANSFERENCIA),
  );
}
