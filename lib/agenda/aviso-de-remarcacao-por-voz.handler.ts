/**
 * Adapter fino que pluga `aplicaAvisoDeRemarcacaoPorVoz`
 * (`./aviso-de-remarcacao-por-voz.ts`) no dispatcher do `event_log`, com as
 * dependências de produção — as MESMAS peças do lembrete ao contato
 * (`app/api/v1/cron/agenda-reminder/route.ts`): remetente, janela de disparo,
 * espaçamento do canal, conversa e `sendMessageHandler`.
 *
 * `naOrgParada: "pula"`: sai para fora e custa a reputação do número.
 */
import { sendMessageHandler } from "@/app/api/v1/messages/_handler";
import { resolverRemetenteDoLembrete } from "@/lib/agenda/remetente-do-lembrete";
import { audit } from "@/lib/audit";
import { adiarAteAJanelaAbrir } from "@/lib/automation/janela-do-canal";
import { ensureConversation } from "@/lib/automation/start-conversation";
import { espacarEnvio } from "@/lib/automation/throttle";
import { contaEmModoLeitura } from "@/lib/billing/assinatura/modo-leitura";
import type { EventHandler, HandlerResult } from "@/lib/event-log/dispatcher";
import { createAdminClient } from "@/lib/supabase/admin";

import {
  AVISO_DE_REMARCACAO_POR_VOZ_HANDLER_KEY,
  EVENTO_AVISO_DE_REMARCACAO_POR_VOZ,
  aplicaAvisoDeRemarcacaoPorVoz,
  gravarItemNaCentral,
  type DepsDoAvisoDeRemarcacao,
} from "./aviso-de-remarcacao-por-voz";
import { ENTIDADE_DO_AGENDAMENTO } from "./tipos";

function depsDeProducao(): DepsDoAvisoDeRemarcacao {
  const admin = createAdminClient();
  return {
    admin,
    clock: () => new Date(),
    remetente: resolverRemetenteDoLembrete,
    janelaDeDisparo: (org, canalId, agora) => adiarAteAJanelaAbrir(admin, org, canalId, agora),
    modoLeitura: (org) => contaEmModoLeitura(admin, org),
    enviar: async (envio) => {
      await espacarEnvio(envio.canalId);
      const conversaId = await ensureConversation(admin, envio.organizationId, envio.contactId, envio.canalId);
      // `webhook_source` é o ator de envio nascido de worker (o mesmo do
      // lembrete); o `id` é o compromisso, para o audit da mensagem
      // correlacionar com a linha que a originou.
      await sendMessageHandler(
        admin,
        {
          organization_id: envio.organizationId,
          actor: { type: "webhook_source", id: envio.appointmentId },
          requestId: `voz-remarcacao:${envio.eventId}`,
        },
        {
          conversation_id: conversaId,
          type: "text",
          body: envio.corpo,
          metadata: { aviso_de_remarcacao_por_voz: envio.eventId },
        } as Parameters<typeof sendMessageHandler>[2],
      );
    },
    abrirItemNaCentral: (item) => gravarItemNaCentral(admin, item),
    audita: (entrada) => {
      // Fire-and-forget, como todo audit do produto. Sem texto e sem telefone.
      void audit({
        action: entrada.action,
        organizationId: entrada.organizationId,
        resourceType: ENTIDADE_DO_AGENDAMENTO,
        resourceId: entrada.resourceId,
        bypassedRls: true,
        metadata: entrada.metadata,
      });
    },
  };
}

export const avisoDeRemarcacaoPorVozHandler: EventHandler = {
  key: AVISO_DE_REMARCACAO_POR_VOZ_HANDLER_KEY,
  naOrgParada: "pula",
  events: [EVENTO_AVISO_DE_REMARCACAO_POR_VOZ],
  async handle(row): Promise<HandlerResult> {
    try {
      return await aplicaAvisoDeRemarcacaoPorVoz(depsDeProducao(), row);
    } catch (err) {
      const detail = err instanceof Error ? err.message : String(err);
      return { consumer_key: AVISO_DE_REMARCACAO_POR_VOZ_HANDLER_KEY, status: "error", detail };
    }
  },
};
