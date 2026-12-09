import type { SupabaseClient } from "@supabase/supabase-js";

import { ehSemCanalDeAtendimento } from "@/lib/atendimento/erro-de-canal";
import type { ServiceBoundary } from "@/lib/atendimento/fronteira";
import { serviceForEvent } from "@/lib/atendimento/origem";

/**
 * A FRONTEIRA DE ATENDIMENTO DE UMA INSCRIÇÃO AUTOMÁTICA (gatilhos «Etapa do
 * funil» e «Negócio criado»).
 *
 * ─── A regra ───────────────────────────────────────────────────────────────
 *
 * A inscrição automática usa SÓ a fronteira resolvida a partir do evento
 * (`fn_service_event_origin`). Quando ela não serve — o atendimento do contato
 * mudou depois do evento, foi encerrado, a demanda fechou —, a resposta é
 * `stale_origin`: o follow-up NÃO nasce e o handler abre o aviso na Central
 * (`lib/followup/aviso-de-origem-obsoleta.ts`). Mover o card dias depois de
 * encerrar o atendimento não pode reabrir a conversa nem mandar mensagem
 * proativa a quem já foi atendido.
 *
 * ─── O que o porte do oficial #5501 queria e não ficou ────────────────────
 *
 * O porte abria o atendimento (`beginServiceAtOrigin`) sempre que a origem do
 * evento não servia, como a inscrição manual faz. Isso reabria conversa
 * encerrada e disparava proativo com dias de atraso, e o aviso da Central
 * nunca era alcançado (revisão do lote 1). A inscrição MANUAL segue abrindo o
 * atendimento (`lib/followup/enroll.ts`): ali há uma pessoa decidindo agora.
 *
 * Do porte fica o que não reabre atendimento: a pergunta pela inscrição viva
 * antes (nos adaptadores) e o motivo próprio `sem_canal` quando a organização
 * não tem número conectado (`service_channel_not_found`), contado em vez de
 * calado. Qualquer OUTRO erro sobe: falha de banco não é recusa de negócio.
 */
export type FronteiraDoEnrollment =
  | { boundary: ServiceBoundary }
  | { recusa: "stale_origin" | "sem_canal" };

export async function fronteiraDoEnrollment(
  admin: SupabaseClient,
  entrada: { organization_id: string; contact_id: string; event_id?: string | null },
): Promise<FronteiraDoEnrollment> {
  // Sem evento não há origem a provar — e abrir atendimento aqui seria a
  // mesma porta que esta função fecha.
  if (!entrada.event_id) return { recusa: "stale_origin" };
  try {
    const doEvento = await serviceForEvent(
      admin,
      entrada.organization_id,
      entrada.event_id,
      entrada.contact_id,
    );
    return doEvento ? { boundary: doEvento } : { recusa: "stale_origin" };
  } catch (erro) {
    if (ehSemCanalDeAtendimento(erro)) return { recusa: "sem_canal" };
    throw erro;
  }
}
