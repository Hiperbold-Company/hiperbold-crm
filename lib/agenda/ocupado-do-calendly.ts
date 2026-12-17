/**
 * O bloco "Ocupado" do Google que É a reunião do Calendly.
 *
 * O Calendly cria o evento na agenda Google de quem atende, e a sincronização o
 * traz como ocupação externa. A reunião já aparece na grade pela linha do CRM
 * (`source = 'calendly'`), então o bloco do MESMO dono, com início e fim
 * iguais, sai da TELA. Só da tela: o motor de horários livres continua
 * contando os dois, e os dois ocupam o mesmo intervalo.
 */
export interface BlocoExterno {
  donoId: string | null;
  iniciaEm: string;
  terminaEm: string;
}

export interface ReuniaoDoCalendly {
  owner_user_id: string | null;
  starts_at: string;
  ends_at: string;
  status: string;
  source?: string | null;
}

function chave(dono: string | null, inicio: string, fim: string): string {
  return `${dono ?? ""}|${new Date(inicio).getTime()}|${new Date(fim).getTime()}`;
}

export function semOcupadoDoCalendly<T extends BlocoExterno>(externos: readonly T[], reunioes: readonly ReuniaoDoCalendly[]): T[] {
  const doCalendly = new Set(
    reunioes
      .filter((r) => r.source === "calendly" && r.status !== "cancelled" && r.owner_user_id)
      .map((r) => chave(r.owner_user_id, r.starts_at, r.ends_at)),
  );
  if (doCalendly.size === 0) return [...externos];
  return externos.filter((e) => !doCalendly.has(chave(e.donoId, e.iniciaEm, e.terminaEm)));
}
