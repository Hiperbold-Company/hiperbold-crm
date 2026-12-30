"use client";

import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import type { ContactSummary } from "@/hooks/inbox/useConversationsRealtime";
import { cn } from "@/lib/utils";
import { iniciaisDoNome } from "@/lib/ui/iniciais";
import { corDoAvatar, useMarcaDoChat } from "@/components/inbox/redesign/marca";

/**
 * O avatar do contato no cabeçalho da conversa aberta (redesign, item B4). No
 * computador só existe com a chave ligada; no celular, nos dois visuais.
 *
 * A foto segue a regra da lista (`ConversationListItem`): a `<img>` só monta
 * quando há arquivo, e nunca para contato anonimizado; sem foto, as iniciais
 * sobre a cor estável do contato.
 */
export function AvatarDoContato({
  contato,
  nome,
  reserva,
  className,
}: {
  contato: ContactSummary | null;
  nome: string;
  reserva: string;
  className?: string;
}) {
  const rd = useMarcaDoChat();
  return (
    <Avatar
      className={cn("h-10 w-10", className)}
      data-rd-chat={rd("avatar")}
      data-rd-cor={corDoAvatar(contato?.id ?? reserva)}
      aria-hidden
    >
      {contato?.avatar_storage_path && !contato.is_anonymized ? (
        // `?v=` com a versão do servidor (oficial #5751): a rota responde 307 com
        // cache privado de 240s por URL, e sem versão a foto trocada pela equipe
        // só aparecia depois de recarregar.
        <AvatarImage
          src={
            contato.avatar_updated_at
              ? `/api/v1/contacts/${contato.id}/avatar?v=${encodeURIComponent(contato.avatar_updated_at)}`
              : `/api/v1/contacts/${contato.id}/avatar`
          }
          alt=""
          className="object-cover"
        />
      ) : null}
      <AvatarFallback className="text-sm font-semibold">{iniciaisDoNome(nome) ?? "?"}</AvatarFallback>
    </Avatar>
  );
}
