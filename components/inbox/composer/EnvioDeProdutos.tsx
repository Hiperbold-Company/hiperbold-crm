"use client";

import { toast } from "sonner";
import { ProductPickerDialog } from "@/components/inbox/composer/ProductPickerDialog";
import { useT } from "@/hooks/i18n/useT";
import { envioIncerto, useEnviarProdutos } from "@/hooks/inbox/useEnviarProdutos";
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
        } catch (erro) {
          if (envioIncerto(erro)) return "incerto";
          return null; // O hook já mostrou o erro.
        }
        // Na fila ou sem confirmação, o cliente ainda não recebeu: o valor do negócio fica como está.
        const chegou = resultado.produtos.some(
          (p) => (p.situacao === "enviado" || p.situacao === "parcial") && !p.na_fila,
        );
        if (atualizarNegocio && !chegou) toast.warning(t("O valor do negócio não foi alterado."));
        if (atualizarNegocio && chegou) {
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
