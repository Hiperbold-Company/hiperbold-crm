"use client";

import { useId } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";

import { Label } from "@/components/ui/label";
import { useT } from "@/hooks/i18n/useT";
import { apiClient } from "@/lib/api/client";

interface Estado {
  owner_user_id: string | null;
  members: Array<{ id: string; name: string; recebe_atendimento?: boolean }>;
}

/**
 * "Dona do número": quem reconecta este número em "Minha conexão" quando ele cai. Só o administrador
 * escolhe (a rota e o banco recusam os demais); quem monta este cartão já só o mostra a admin.
 * Não é a distribuição de conversas (Configurações › Atendimento).
 */
export function DonaDoNumero({ channelId }: { channelId: string }) {
  const t = useT();
  const id = useId();
  const qc = useQueryClient();
  const chave = ["channel-dona", channelId];
  const query = useQuery({
    queryKey: chave,
    queryFn: () => apiClient.get<{ data: Estado }>(`/api/v1/channel-sessions/${channelId}/dona`),
  });
  const salvar = useMutation({
    mutationFn: (owner_user_id: string | null) =>
      apiClient.patch(`/api/v1/channel-sessions/${channelId}/dona`, { owner_user_id }),
    onSuccess: async () => {
      await qc.invalidateQueries({ queryKey: chave });
      toast.success(t("Dona do número atualizada."));
    },
    onError: () => toast.error(t("Não foi possível salvar. Tente novamente.")),
  });
  // Resposta fora do formato vira o mesmo aviso do erro: o seletor nunca derruba o Gerenciar inteiro.
  const estado = query.data?.data;
  const valido = !!estado && Array.isArray(estado.members);
  if (query.isError || (query.data && !valido)) {
    return <p role="alert" className="text-xs text-destructive">{t("Não foi possível ler a dona do número.")}</p>;
  }
  if (!estado || !valido) return null;
  return (
    <div className="flex flex-col gap-1" data-testid="dona-do-numero">
      <Label htmlFor={id}>{t("Dona do número")}</Label>
      <select
        id={id}
        className="h-9 rounded-md border border-input bg-background px-2 text-sm"
        value={estado.owner_user_id ?? ""}
        disabled={salvar.isPending}
        aria-describedby={`${id}-desc`}
        onChange={(e) => salvar.mutate(e.target.value || null)}
      >
        <option value="">{t("Ninguém")}</option>
        {estado.members.filter((m) => m.recebe_atendimento !== false || m.id === estado.owner_user_id).map((m) => (
          <option key={m.id} value={m.id}>
            {m.name}
          </option>
        ))}
      </select>
      <p id={`${id}-desc`} className="text-xs text-muted-foreground">
        {t("Quem usa este WhatsApp no próprio celular. Ela vê o número em \"Minha conexão\" e consegue reconectá-lo quando cair, sem ver as outras conexões.")}
      </p>
    </div>
  );
}
