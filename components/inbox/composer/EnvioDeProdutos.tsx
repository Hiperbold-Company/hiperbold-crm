"use client";

import { toast } from "sonner";
import { ProductPickerDialog } from "@/components/inbox/composer/ProductPickerDialog";
import { useT } from "@/hooks/i18n/useT";
import { useEnviarProdutos } from "@/hooks/inbox/useEnviarProdutos";
import { apiClient } from "@/lib/api/client";
import type { ResultadoDoEnvioDeProdutos } from "@/lib/schemas/envio-de-produtos";

/** O seletor de produtos ligado ao envio da conversa. O compositor só o monta quando aberto. */
export function EnvioDeProdutos({
  conversationId,
  contactId,
  aceitaImagem,
  onFechar,
  onInsertText,
}: {
  conversationId: string;
  contactId?: string | null;
  aceitaImagem: boolean;
  onFechar: () => void;
  onInsertText: (texto: string) => void;
}) {
  const t = useT();
  const enviar = useEnviarProdutos();
  return (
    <ProductPickerDialog
      open
      onOpenChange={(aberto) => {
        if (!aberto) onFechar();
      }}
      contactId={contactId}
      sending={enviar.isPending}
      aceitaImagem={aceitaImagem}
      onInsertText={onInsertText}
      onSendProduct={async ({ envio, atualizarNegocio }) => {
        let resultado: ResultadoDoEnvioDeProdutos;
        try {
          resultado = await enviar.mutateAsync({ conversationId, envio });
        } catch {
          return null; // O hook já mostrou o erro.
        }
        if (atualizarNegocio && resultado.produtos.some((p) => p.situacao !== "nao_enviado")) {
          try {
            await apiClient.patch(`/api/v1/leads/${atualizarNegocio.leadId}`, {
              value_cents: atualizarNegocio.valueCents,
            });
          } catch {
            toast.error(t("Mensagem enviada, mas não foi possível atualizar o valor do negócio."));
          }
        }
        return resultado;
      }}
    />
  );
}
