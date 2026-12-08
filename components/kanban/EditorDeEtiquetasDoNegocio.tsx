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
 *   `contact_tags`): edita as etiquetas do CONTATO partindo delas — nunca da
 *   lista efetiva, que levaria as do negócio para dentro do contato —, mas grava
 *   pela rota do NEGÓCIO (`PATCH /api/v1/leads/{id}` com `tags_adicionar` /
 *   `tags_remover`): a escrita emite o par `lead.tag_added` + `contact.tag_added`
 *   (as automações "Tag adicionada › Negócio" disparam) e passa pelas guardas da
 *   rota do negócio. O quadro do funil é relido depois.
 * - Negócio COM contato mas sem `contact_tags` (veio de fora do quadro): LÊ o
 *   contato (`GET /api/v1/contacts/{id}`) e só então edita o CONTATO partindo
 *   das etiquetas dele (a escrita é a mesma diferença). Nunca manda uma lista inteira pelo negócio: uma tela que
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
  if (lead.contact_id) {
    // A leitura do contato (react-query) só existe quando o quadro não mandou
    // `contact_tags`: o caso comum não monta consulta nenhuma.
    if (!Array.isArray(lead.contact_tags)) {
      return <EditorQueLeOContato leadId={lead.id} contactId={lead.contact_id} pipelineId={pipelineId} orgId={orgId} />;
    }
    return (
      <EditorDasTagsDoContato
        leadId={lead.id}
        contactId={lead.contact_id}
        pipelineId={pipelineId}
        orgId={orgId}
        tags={lead.contact_tags}
      />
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

function EditorDasTagsDoContato({
  leadId,
  contactId,
  pipelineId,
  orgId,
  tags,
}: {
  leadId: string;
  contactId: string;
  pipelineId: string;
  orgId: string;
  tags: string[] | null;
}) {
  const t = useT();
  return (
    <div className="space-y-2">
      <p className="text-sm font-medium">{t("Tags do contato")}</p>
      {tags ? (
        // As etiquetas são as do CONTATO, mas a escrita vai pela rota do NEGÓCIO
        // (diferença): o par lead.tag_added + contact.tag_added sai, e as
        // automações "Tag adicionada › Negócio" disparam.
        <ContactTagsEditor
          entityType="contato_do_negocio"
          leadId={leadId}
          entityId={contactId}
          pipelineId={pipelineId}
          orgId={orgId}
          tags={tags}
        />
      ) : null}
    </div>
  );
}

/** Negócio com contato sem `contact_tags` em mãos: lê o contato e só então edita (enquanto não chega, nada). */
function EditorQueLeOContato({
  leadId,
  contactId,
  pipelineId,
  orgId,
}: {
  leadId: string;
  contactId: string;
  pipelineId: string;
  orgId: string;
}) {
  const contato = useContact(contactId);
  return (
    <EditorDasTagsDoContato
      leadId={leadId}
      contactId={contactId}
      pipelineId={pipelineId}
      orgId={orgId}
      tags={contato.data?.data?.tags ?? null}
    />
  );
}
