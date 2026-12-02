/**
 * O EVENTO DA LIGAÇÃO PERDIDA — a ponte entre o worker de voz e o
 * `event_log`.
 *
 * O worker SIP sabe o que ninguém mais sabe: a ligação RECEBIDA morreu tocando
 * sem ser atendida. Até aqui esse fato só virava `voice_calls.end_reason =
 * 'timeout'` — verdade no banco e invisível para o motor de automação, que
 * escuta o `event_log`. Quem ligou para um prestador de serviço que estava
 * trabalhando não recebia nem telefonema nem mensagem.
 *
 * A publicação passa pelo `emit_event` (RPC com a chave de serviço, sem sessão),
 * o MESMO caminho da varredura `cron/lead-time-triggers`. Não é INSERT direto
 * em `event_log`: é o `emit_event` que carimba a ORIGEM do atendimento
 * (`service_origin`) no instante da emissão, e sem ela `fn_service_event_origin`
 * recusa (`service_stale`) e a ação de WhatsApp da regra nunca envia. O par
 * `(voice_call.missed, contact)` é conhecido por `fn_service_event_contact`
 * desde a migration 1066, que também reserva o tipo ao servidor (login recebe
 * 42501). O consumidor é o motor de automação, que assina `TRIGGER_EVENTS`.
 *
 * `entity_kind = 'contact'` porque é o CONTATO que a ação de WhatsApp precisa
 * no contexto: o `buildContext` do motor hidrata `context.contact` pela linha do
 * evento, e sem isso a regra rodaria sem saber para quem mandar. O telefone vai
 * no payload junto do `call_id` para quem consome por webhook conseguir
 * rastrear a ligação que originou o aviso.
 *
 * O `emit_event` grava com o `status` padrão (`pending`), que é o que o dreno do
 * `event_log` enxerga — o oposto do `voice_call.ended` da ponte do WaCalls, que
 * é evento de REGISTRO e nasce `done`.
 *
 * NUNCA lança: perder o aviso é ruim, derrubar o encerramento da ligação é
 * pior. Quem chama está no meio do `ChannelDestroyed`, e a linha já está
 * gravada como encerrada.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import { logger } from "@/lib/logger";
import type { GatilhoDeAutomacao } from "@/lib/schemas/webhooks";

/**
 * O tipo no `event_log`, na regra e no rótulo da tela. O `satisfies` amarra o
 * produtor ao catálogo: renomear a chave em `ENTIDADE_ESPERADA_POR_GATILHO`
 * reprova a compilação aqui, em vez de deixar o worker publicando um tipo que
 * nenhuma regra escuta.
 */
export const EVENTO_LIGACAO_PERDIDA = "voice_call.missed" satisfies GatilhoDeAutomacao;

export interface ChamadaPerdida {
  organizationId: string;
  /** `voice_calls.id` — o que o webhook usa para achar a chamada. */
  callId: string;
  /** Contato resolvido pelo número de quem liga. `null` = número desconhecido. */
  contactId: string | null;
  /** O número de quem ligou, como o Asterisk entregou. */
  peerPhone: string | null;
  /** `voice_calls.end_reason` do fechamento (hoje sempre `timeout`). */
  endReason: string;
}

/**
 * Janela de deduplicação: no máximo UM `voice_call.missed` por (organização,
 * contato — ou número, quando o contato é desconhecido) a cada 30 minutos.
 *
 * Sem ela, quem liga repetidamente e deixa cair gera um evento e uma mensagem
 * por chamada: esgota a cota diária do canal e, com identificador de chamada
 * forjado, faria o WhatsApp sair em série para um terceiro. Quem ligou três
 * vezes seguidas precisa de UMA resposta, não de três.
 */
export const JANELA_DE_DEDUPLICACAO_MS = 30 * 60 * 1000;

/**
 * Já houve aviso deste contato/número na janela? A consulta usa o índice
 * `event_log_org_type_idx` (organização, tipo, data). Falha de leitura NÃO
 * cala o aviso (devolve `false` com log): é rara, e perder a resposta a quem
 * ligou é o defeito que o gatilho existe para consertar.
 */
async function avisoRecenteDaMesmaOrigem(admin: SupabaseClient, chamada: ChamadaPerdida): Promise<boolean> {
  try {
    const desde = new Date(Date.now() - JANELA_DE_DEDUPLICACAO_MS).toISOString();
    let consulta = admin
      .from("event_log")
      .select("id")
      .eq("organization_id", chamada.organizationId)
      .eq("event_type", EVENTO_LIGACAO_PERDIDA)
      .gte("created_at", desde);
    if (chamada.contactId) consulta = consulta.eq("entity_id", chamada.contactId);
    else if (chamada.peerPhone) consulta = consulta.eq("payload->>peer_phone", chamada.peerPhone);
    // Sem contato e sem número, a origem é a própria organização: um aviso por janela.
    const { data, error } = await consulta.limit(1);
    if (error) throw new Error(error.message);
    return (data ?? []).length > 0;
  } catch (err) {
    logger.warn("[voip.ligacao-perdida] não consegui conferir avisos recentes; publicando mesmo assim", {
      organization_id: chamada.organizationId,
      call_id: chamada.callId,
      error: err instanceof Error ? err.message : String(err),
    });
    return false;
  }
}

/**
 * Publica `voice_call.missed`. Devolve `true` quando a linha foi gravada e
 * `false` quando não publicou — por falha ou porque o mesmo contato/número já
 * teve aviso na janela de deduplicação.
 */
export async function publicarLigacaoPerdida(
  admin: SupabaseClient,
  chamada: ChamadaPerdida,
): Promise<boolean> {
  if (await avisoRecenteDaMesmaOrigem(admin, chamada)) {
    logger.info("[voip.ligacao-perdida] aviso já publicado para esta origem na janela; ignorado", {
      organization_id: chamada.organizationId,
      call_id: chamada.callId,
    });
    return false;
  }
  try {
    const { error } = await admin.rpc("emit_event" as never, {
      p_event_type: EVENTO_LIGACAO_PERDIDA,
      p_entity_kind: "contact",
      p_entity_id: chamada.contactId,
      p_payload: {
        contact_id: chamada.contactId,
        call_id: chamada.callId,
        peer_phone: chamada.peerPhone,
        end_reason: chamada.endReason,
      },
      p_metadata: { actor_kind: "system", source: "workers/voice-agent" },
      p_organization_id: chamada.organizationId,
    } as never);
    if (error) {
      logger.warn("[voip.ligacao-perdida] ligação encerrada, mas o evento não foi publicado", {
        organization_id: chamada.organizationId,
        call_id: chamada.callId,
        error: error.message,
      });
      return false;
    }
    return true;
  } catch (err) {
    logger.warn("[voip.ligacao-perdida] falha inesperada ao publicar o evento", {
      organization_id: chamada.organizationId,
      call_id: chamada.callId,
      error: err instanceof Error ? err.message : String(err),
    });
    return false;
  }
}
