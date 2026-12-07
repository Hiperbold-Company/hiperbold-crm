"use client";
import { useT } from "@/hooks/i18n/useT";
import { ContactTagsEditor } from "@/components/inbox/ContactTagsEditor";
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
 * - Negócio COM contato mas sem `contact_tags` (veio de fora do quadro): o
 *   editor do negócio partindo da lista EFETIVA (`tags`); o servidor compara com
 *   a efetiva e grava a diferença no contato. Partir de uma lista vazia ou da
 *   coluna crua apagaria as etiquetas do contato no primeiro clique.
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
  if (lead.contact_id && Array.isArray(lead.contact_tags)) {
    return (
      <div className="space-y-2">
        <p className="text-sm font-medium">{t("Tags do contato")}</p>
        <ContactTagsEditor
          entityId={lead.contact_id}
          pipelineId={pipelineId}
          orgId={orgId}
          tags={lead.contact_tags}
        />
      </div>
    );
  }
  return (
    <div className="space-y-2">
      <p className="text-sm font-medium">{lead.contact_id ? t("Tags do contato") : t("Tags do negócio")}</p>
      <ContactTagsEditor
        entityType="lead"
        entityId={lead.id}
        pipelineId={pipelineId}
        orgId={orgId}
        tags={lead.contact_id ? (lead.tags ?? []) : (lead.tags_do_negocio ?? lead.tags ?? [])}
      />
    </div>
  );
}
