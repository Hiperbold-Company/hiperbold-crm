"use client";
import { useT } from "@/hooks/i18n/useT";
import { ContactTagsEditor } from "@/components/inbox/ContactTagsEditor";
import { useContact } from "@/hooks/contacts/useContact";
import type { Lead } from "@/lib/types/leads";

/**
 * O editor de etiquetas dentro de "Editar negócio" e do dossiê — parte 2a da
 * unificação das etiquetas no contato (decisão do dono: a etiqueta mora na
 * PESSOA).
 *
 * - Negócio COM contato e com as etiquetas do contato em mãos (o quadro manda
 *   `contact_tags`): edita o CONTATO, por `PATCH /api/v1/contacts/{id}`, partindo
 *   das etiquetas do contato — nunca da lista efetiva, que levaria as do negócio
 *   para dentro do contato. O quadro do funil é relido depois.
 * - Negócio COM contato mas sem `contact_tags` (veio de fora do quadro): LÊ o
 *   contato (`GET /api/v1/contacts/{id}`) e só então edita o CONTATO partindo
 *   das etiquetas dele. Nunca manda uma lista inteira pelo negócio: uma tela que
 *   entregasse a coluna crua em `tags` (a Lista do funil fazia isso) apagaria as
 *   etiquetas do contato no primeiro clique. Enquanto o contato não chega, o
 *   editor não aparece.
 * - Negócio SEM contato: o caminho antigo, na coluna do próprio negócio.
 */
export function EditorDeEtiquetasDoNegocio({
  lead,
  pipelineId,
  orgId,
}: {
  lead: Pick<Lead, "id" | "contact_id" | "tags" | "tags_do_negocio" | "contact_tags">;
  pipelineId: string;
  orgId: string;
}) {
  const t = useT();
  const precisaLerContato = !!lead.contact_id && !Array.isArray(lead.contact_tags);
  // O hook é chamado em toda renderização (regra dos hooks); com id vazio ele não busca nada.
  const contato = useContact(precisaLerContato ? (lead.contact_id as string) : "");
  if (lead.contact_id) {
    const tagsDoContato = Array.isArray(lead.contact_tags)
      ? lead.contact_tags
      : (contato.data?.data?.tags ?? null);
    return (
      <div className="space-y-2">
        <p className="text-sm font-medium">{t("Tags do contato")}</p>
        {tagsDoContato ? (
          <ContactTagsEditor
            entityId={lead.contact_id}
            pipelineId={pipelineId}
            orgId={orgId}
            tags={tagsDoContato}
          />
        ) : null}
      </div>
    );
  }
  return (
    <div className="space-y-2">
      <p className="text-sm font-medium">{t("Tags do negócio")}</p>
      <ContactTagsEditor
        entityType="lead"
        entityId={lead.id}
        pipelineId={pipelineId}
        orgId={orgId}
        tags={lead.tags_do_negocio ?? lead.tags ?? []}
      />
    </div>
  );
}
