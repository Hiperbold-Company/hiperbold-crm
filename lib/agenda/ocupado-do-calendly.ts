/**
 * A reunião do Calendly na GRADE: origem certa e sem o "Ocupado" repetido.
 *
 * O Calendly cria o evento na agenda Google de quem atende, e a sincronização o
 * traz como ocupação externa. A reunião já aparece na grade pela linha do CRM
 * (`source = 'calendly'`), então o bloco que coincide com ela sai da TELA. Só
 * da tela: o motor de horários livres continua contando os dois, e os dois
 * ocupam o mesmo intervalo.
 *
 * Regra do bloco escondido:
 *  - reunião COM dono: esconde o bloco do MESMO dono com início e fim iguais;
 *  - reunião SEM dono (entrou sem dono por conflito, ou o anfitrião não é
 *    membro): esconde o bloco de QUALQUER dono com início e fim iguais. Sem
 *    dono não dá para saber de quem é o Google; o horário idêntico ao minuto é
 *    o sinal, e o pior caso é esconder um bloco que estava sobreposto à
 *    reunião de qualquer forma.
 *
 * Usada pela semente do servidor (`app/app/agenda/page.tsx`) E pelo GET de
 * `/api/v1/agenda/agendamentos`, que é quem a tela usa depois do primeiro
 * refetch. As duas fazem a MESMA pergunta.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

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

function instante(iso: string): number {
  return new Date(iso).getTime();
}

function chave(dono: string | null, inicio: string, fim: string): string {
  return `${dono ?? ""}|${instante(inicio)}|${instante(fim)}`;
}

export function semOcupadoDoCalendly<T extends BlocoExterno>(externos: readonly T[], reunioes: readonly ReuniaoDoCalendly[]): T[] {
  const ativas = reunioes.filter((r) => r.source === "calendly" && r.status !== "cancelled");
  if (ativas.length === 0) return [...externos];
  const comDono = new Set(ativas.filter((r) => r.owner_user_id).map((r) => chave(r.owner_user_id, r.starts_at, r.ends_at)));
  const semDono = new Set(ativas.filter((r) => !r.owner_user_id).map((r) => chave(null, r.starts_at, r.ends_at)));
  return externos.filter(
    (e) => !comDono.has(chave(e.donoId, e.iniciaEm, e.terminaEm)) && !semDono.has(chave(null, e.iniciaEm, e.terminaEm)),
  );
}

export interface ItemDaLista {
  id: string;
  donoId: string | null;
  iniciaEm: string;
  terminaEm: string;
  situacao: string;
  origem?: string;
}

/**
 * Marca `origem: "calendly"` nos itens que são reunião do Calendly e tira dos
 * `externos` o bloco do Google que é a mesma reunião. Puro: o conjunto de ids
 * do Calendly vem de `idsDoCalendly`.
 */
export function aplicarOrigemDoCalendly<A extends ItemDaLista, E extends BlocoExterno>(
  agendamentos: readonly A[],
  externos: readonly E[],
  idsDoCalendly: ReadonlySet<string>,
): { agendamentos: A[]; externos: E[] } {
  if (idsDoCalendly.size === 0) return { agendamentos: [...agendamentos], externos: [...externos] };
  const marcados = agendamentos.map((a) => (idsDoCalendly.has(a.id) ? ({ ...a, origem: "calendly" } as A) : a));
  const reunioes: ReuniaoDoCalendly[] = marcados
    .filter((a) => a.origem === "calendly")
    .map((a) => ({ owner_user_id: a.donoId, starts_at: a.iniciaEm, ends_at: a.terminaEm, status: a.situacao, source: "calendly" }));
  return { agendamentos: marcados, externos: semOcupadoDoCalendly(externos, reunioes) };
}

/** Quais destes ids são reunião do Calendly. Falha de leitura = conjunto vazio (a grade segue). */
export async function idsDoCalendly(db: SupabaseClient, organizationId: string, ids: readonly string[]): Promise<Set<string>> {
  if (ids.length === 0) return new Set();
  const { data, error } = await db
    .from("calendar_appointments")
    .select("id")
    .eq("organization_id", organizationId)
    .eq("source", "calendly")
    .in("id", [...ids]);
  if (error) return new Set();
  return new Set(((data as Array<{ id: string }> | null) ?? []).map((r) => r.id));
}
