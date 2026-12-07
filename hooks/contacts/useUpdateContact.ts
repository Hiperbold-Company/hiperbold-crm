"use client";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { apiClient } from "@/lib/api/client";
import { showApiError } from "@/components/feedback/ApiErrorToast";
import type { Contact } from "@/lib/types/contacts";
import type { ContactPatch } from "@/lib/schemas/contacts";
import type { BoardData } from "@/lib/kanban/types";
import { etiquetasEfetivas } from "@/lib/contacts/etiquetas-efetivas";

/**
 * `opcoes.quadro`: o funil cujo quadro é relido depois da gravação — o editor de
 * etiquetas de um negócio com contato grava no contato (parte 2a), e sem isto o
 * card seguiria com as etiquetas velhas.
 */
export function useUpdateContact(id: string, opcoes: { quadro?: string } = {}) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (patch: ContactPatch) =>
      apiClient.patch<{ data: Contact }>(`/api/v1/contacts/${id}`, patch),
    onError: showApiError,
    onSuccess: (resposta) => {
      qc.invalidateQueries({ queryKey: ["contact", id] });
      qc.invalidateQueries({ queryKey: ["contacts"] });
      // O Inbox (CRMSidePanel) lê o contato via conversation.contacts, não via
      // ["contact", id] — sem isto, editar tags/nome do contato por aqui não
      // refletia na tela até trocar de conversa (parecia "não fez nada").
      qc.invalidateQueries({ queryKey: ["conversations"] });
      // As tags do contato ALIMENTAM a lista de sugestões do editor
      // (`useContactTagVocabulary`, staleTime de 5min). Sem isto, a tag criada
      // digitando só virava sugestão para os outros contatos até cinco minutos
      // depois, e o chip recém-aplicado sumia da tela pelo filtro local, não
      // porque a lista tivesse sido relida. Sem `orgId`: casa por prefixo.
      qc.invalidateQueries({ queryKey: ["contact-tag-vocabulary"] });
      if (opcoes.quadro) {
        // Antes do refetch: o card e o editor já partem da lista nova, senão um
        // segundo clique rápido mandaria a lista velha e desfaria o primeiro.
        const gravadas = resposta?.data?.tags;
        if (Array.isArray(gravadas)) {
          qc.setQueryData<BoardData>(["board", opcoes.quadro], (atual) =>
            atual
              ? {
                  ...atual,
                  leads: atual.leads.map((l) =>
                    l.contact_id === id
                      ? { ...l, contact_tags: gravadas, tags: etiquetasEfetivas(gravadas, l.tags_do_negocio ?? []) }
                      : l,
                  ),
                }
              : atual,
          );
        }
        qc.invalidateQueries({ queryKey: ["board", opcoes.quadro] });
      }
    },
  });
}
