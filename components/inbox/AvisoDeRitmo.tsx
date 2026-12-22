"use client";
import { useState } from "react";

import { useMarcaDoChat } from "@/components/inbox/redesign/marca";
import { Button } from "@/components/ui/button";
import { useT } from "@/hooks/i18n/useT";
import { useRitmoDeConversasNovas } from "@/hooks/inbox/useRitmoDeConversasNovas";
import { canalTemRiscoDeBanimento } from "@/lib/channels/capabilities";
import type { ConversationWithContact } from "@/hooks/inbox/useConversationsRealtime";
import { Warning } from "@/lib/ui/icons";

/** "Entendi" vale até o nível mudar ou o dia virar. Em memória: recarregar volta a avisar. */
const vistos = new Set<string>();

/**
 * MUITAS CONVERSAS NOVAS POR ESTE NÚMERO, acima do campo de mensagem.
 *
 * Só avisa: o Enviar continua igual. Aparece em conversa que o cliente ainda não
 * respondeu, a partir de 80% do ritmo recomendado para a conexão; a contagem é do
 * NÚMERO, com as conversas que os colegas abriram.
 */
export function AvisoDeRitmo({
  conversa,
}: {
  conversa: Pick<ConversationWithContact, "id" | "is_group" | "last_inbound_at" | "channel_sessions">;
}) {
  const t = useT();
  const rd = useMarcaDoChat();
  const { data } = useRitmoDeConversasNovas(
    conversa.id,
    !conversa.is_group &&
      !conversa.last_inbound_at &&
      canalTemRiscoDeBanimento(conversa.channel_sessions?.provider),
  );
  const [, redesenhar] = useState(0);
  if (!data) return null;
  const chave = `${conversa.id}:${data.nivel}:${new Date().toDateString()}`;
  if (vistos.has(chave)) return null;

  const noLimite = data.nivel === "limite";
  const contagem = (
    data.janela === "hora"
      ? t("{usadas} de {limite} conversas novas na última hora.")
      : t("{usadas} de {limite} conversas novas nas últimas 24 horas.")
  )
    .replace("{usadas}", String(data.usadas))
    .replace("{limite}", String(data.limite));

  return (
    <div
      role="status"
      data-testid="aviso-de-ritmo"
      data-nivel={data.nivel}
      data-rd-chat={rd("aviso-ritmo")}
      className="flex gap-2 border-t border-warning bg-warning-bg px-4 py-2 text-xs text-warning-fg max-md:flex-col"
    >
      <div className="flex min-w-0 flex-1 gap-2">
        <Warning size={16} className="mt-0.5 shrink-0" aria-hidden />
        <div className="min-w-0 flex-1">
          <p className="font-medium">
            {noLimite
              ? t("Limite de conversas novas atingido neste número")
              : t("Muitas conversas novas por este número")}
          </p>
          <p>
            {noLimite
              ? t("Espere alguns minutos antes de chamar outro contato novo, ou use outro número.")
              : `${contagem} ${t("Contato novo demais em pouco tempo pode fazer o WhatsApp restringir o número.")}`}
            {data.aquecendo ? ` ${t("Este número ainda está em aquecimento.")}` : null}
          </p>
          <div className="mt-1.5 h-1 w-full overflow-hidden rounded-full bg-warning/20" aria-hidden>
            <div
              data-rd-chat={rd("aviso-ritmo-barra")}
              className="h-full bg-warning"
              style={{ width: `${Math.min(100, Math.round((data.usadas / data.limite) * 100))}%` }}
            />
          </div>
        </div>
      </div>
      <Button
        type="button"
        size="sm"
        variant="ghost"
        className="shrink-0 self-end text-warning-fg max-md:min-h-11 md:self-center"
        onClick={() => {
          vistos.add(chave);
          redesenhar((n) => n + 1);
        }}
      >
        {t("Entendi")}
      </Button>
    </div>
  );
}
