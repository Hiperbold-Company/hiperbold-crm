"use client";

import { useId } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { useT } from "@/hooks/i18n/useT";
import { apiClient } from "@/lib/api/client";

interface Estado { cria_negocio: boolean }

/** Chave por conexão: conversa nova vira negócio no funil? Ligada por padrão; mesma porta em todo tipo de conexão. */
export function ChannelCriaNegocio({ channelId }: { channelId: string }) {
  const t = useT();
  const id = useId();
  const qc = useQueryClient();
  const chave = ["channel-cria-negocio", channelId];
  const query = useQuery({
    queryKey: chave,
    queryFn: () => apiClient.get<{ data: Estado }>(`/api/v1/channel-sessions/${channelId}/cria-negocio`),
  });
  const salvar = useMutation({
    mutationFn: (cria_negocio: boolean) =>
      apiClient.patch<{ data: Estado }>(`/api/v1/channel-sessions/${channelId}/cria-negocio`, { cria_negocio }),
    onSuccess: (saved) => {
      qc.setQueryData(chave, saved);
      toast.success(t("Criação de negócio atualizada."));
    },
    onError: () => toast.error(t("Não foi possível salvar. Tente novamente.")),
  });
  if (query.isError) {
    return <p role="alert" className="text-xs text-destructive">{t("Não foi possível carregar a configuração de negócio desta conexão.")}</p>;
  }
  if (!query.data) return null;
  return (
    <div className="flex items-start gap-3">
      <Switch id={id} checked={query.data.data.cria_negocio} disabled={salvar.isPending}
        onCheckedChange={(valor) => salvar.mutate(valor)} aria-describedby={`${id}-desc`} />
      <div className="flex flex-col gap-0.5">
        <Label htmlFor={id}>{t("Criar negócio no funil")}</Label>
        <p id={`${id}-desc`} className="text-xs text-muted-foreground">
          {t("Conversas novas que chegam por este número viram negócio no funil de entrada. Desligue nos números que só atendem e não captam.")}
        </p>
      </div>
    </div>
  );
}
