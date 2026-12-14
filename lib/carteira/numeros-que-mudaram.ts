/**
 * #3732 — a troca de carteira pode mudar o NÚMERO das conversas do cliente
 * (`fn_definir_carteira_do_cliente` passa as abertas pela
 * `fn_conversation_assign`). Quem troca a carteira tira a foto ANTES
 * (`conversasDoContato`) e, depois, registra na linha do tempo cada conversa
 * que mudou de número (`registrarNumerosQueMudaram`). Usado pela tela da
 * carteira (`contacts/[id]/carteira`) e pelo "assumir preenche a carteira"
 * (`preenche-ao-assumir.ts`): um registro só, as duas portas.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import type { Actor } from "@/lib/api/handlers/types";
import { registrarTrocaDeComando } from "@/lib/inbox/atividade-de-comando";

/** O número em que cada conversa do contato está — a foto que a troca compara. */
export interface NumeroDaConversa {
  id: string;
  channel_session_id: string | null;
  assigned_to_user_name: string | null;
}

/**
 * Leitura pelo cliente ADMIN, filtrada pela organização do cookie: a foto é do
 * contato inteiro, e conversa com outra pessoa não é visível pela RLS de quem
 * troca a carteira. Falha de leitura devolve lista vazia — a troca de carteira
 * não depende dela.
 */
export async function conversasDoContato(
  admin: SupabaseClient,
  orgId: string,
  contactId: string,
): Promise<NumeroDaConversa[]> {
  const { data, error } = await admin
    .from("conversations")
    .select("id, channel_session_id, assigned_to_user_name")
    .eq("organization_id", orgId)
    .eq("contact_id", contactId);
  if (error || !data) return [];
  return data as NumeroDaConversa[];
}

/**
 * #3732 — o número que mudou na troca de carteira vira linha na linha do tempo.
 *
 * A `fn_definir_carteira_do_cliente` passa as conversas abertas pela
 * `fn_conversation_assign`, que já troca o número junto com o dono; o que faltava
 * era o registro na conversa — a auditoria do CONTATO (`contact.carteira_changed`)
 * conta a troca de dono, não que o cliente passou a ser atendido por outro
 * WhatsApp. A frase é a mesma da transferência ("Continua pelo número de
 * {nome}"), porque é a mesma coisa que aconteceu: a conversa mudou de número.
 *
 * Fire-and-forget por dentro de `registrarTrocaDeComando`: a carteira já foi
 * gravada, e a linha do tempo não pode derrubar a operação que ela descreve.
 */
export async function registrarNumerosQueMudaram(p: {
  supabase: SupabaseClient;
  admin: SupabaseClient;
  organizationId: string;
  contactId: string;
  antes: NumeroDaConversa[];
  ator: Actor;
}): Promise<void> {
  const depois = await conversasDoContato(p.admin, p.organizationId, p.contactId);
  if (depois.length === 0) return;
  const antesPorId = new Map(p.antes.map((c) => [c.id, c.channel_session_id]));

  for (const conversa of depois) {
    if (!antesPorId.has(conversa.id)) continue;
    const anterior = antesPorId.get(conversa.id) ?? null;
    if (anterior === conversa.channel_session_id) continue;
    await registrarTrocaDeComando({
      supabase: p.supabase,
      organizationId: p.organizationId,
      conversationId: conversa.id,
      contactId: p.contactId,
      tipo: "conversation_transferred",
      actor: p.ator,
      motivo: `Continua pelo número de ${conversa.assigned_to_user_name?.trim() || "outro atendente"}`,
      payload: { numero_anterior: anterior, numero_novo: conversa.channel_session_id },
    });
  }
}
