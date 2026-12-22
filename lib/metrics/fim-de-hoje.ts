import { instanteDe, partesNoFuso } from "@/lib/agenda/fuso";
import { fusoUtilizavel } from "@/lib/tempo/fusos";

/**
 * O fim (aberto) da janela que não veio na query: a virada de hoje para amanhã no fuso da empresa. A venda
 * registrada hoje vale meio-dia (migration 1305): com o fim em "agora", a da manhã só aparecia à tarde.
 */
export function fimDeHoje(agora: Date, fuso: string | null | undefined): Date {
  const tz = fusoUtilizavel(fuso);
  const p = partesNoFuso(agora, tz);
  // O calendário vira mês e ano sozinho.
  const amanha = new Date(Date.UTC(p.ano, p.mes - 1, p.dia + 1));
  return instanteDe(
    {
      ano: amanha.getUTCFullYear(),
      mes: amanha.getUTCMonth() + 1,
      dia: amanha.getUTCDate(),
      hora: 0,
      minuto: 0,
      segundo: 0,
    },
    tz,
  );
}
