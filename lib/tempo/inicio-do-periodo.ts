import { instanteDe, partesNoFuso } from "@/lib/agenda/fuso";
import { fusoUtilizavel } from "@/lib/tempo/fusos";

/**
 * Onde "hoje" e "o mês" começam, no fuso da ORGANIZAÇÃO (`organizations.timezone`).
 *
 * Em UTC, "hoje" de uma empresa de São Paulo zerava às 21h e o mês virava três
 * horas antes da meia-noite local. Fuso ausente ou que o `Intl` recusa cai no
 * padrão do produto (`fusoUtilizavel`) — o contador nunca derruba a tela.
 */
export function inicioDoDiaNoFuso(agora: Date, fuso: string | null | undefined): Date {
  const tz = fusoUtilizavel(fuso);
  const p = partesNoFuso(agora, tz);
  return instanteDe({ ano: p.ano, mes: p.mes, dia: p.dia }, tz);
}

/** O primeiro instante do mês corrente, no fuso da organização. */
export function inicioDoMesNoFuso(agora: Date, fuso: string | null | undefined): Date {
  const tz = fusoUtilizavel(fuso);
  const p = partesNoFuso(agora, tz);
  return instanteDe({ ano: p.ano, mes: p.mes, dia: 1 }, tz);
}
