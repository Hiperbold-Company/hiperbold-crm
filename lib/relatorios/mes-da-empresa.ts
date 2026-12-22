import { dataIsoNoFuso } from "@/lib/propostas/data-no-fuso";

/**
 * O período padrão dos relatórios: do dia 1º até hoje no calendário da
 * ORGANIZAÇÃO. O dia UTC já é o seguinte às 21h de Brasília, e na virada do mês
 * o relatório abria no mês que ainda não começou.
 */
export function mesAteHoje(fuso: string, agora: Date = new Date()): { de: string; ate: string } {
  const ate = dataIsoNoFuso(agora, fuso);
  return { de: `${ate.slice(0, 7)}-01`, ate };
}
