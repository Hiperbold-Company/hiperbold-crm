"use client";

/**
 * Texto da aba "Convites" no redesign: o nome e, ao lado, quantos convites
 * esperam resposta (selo do protótipo v49). Lê a mesma lista de convites da aba.
 */
import { useT } from "@/hooks/i18n/useT";
import { useTeamInvites } from "@/hooks/team/useTeamInvites";

export function RotuloDeConvites() {
  const t = useT();
  const { data } = useTeamInvites();
  const pendentes = (data?.data ?? []).filter((c) => c.status === "pendente").length;
  return (
    <>
      {t("Convites")}
      {pendentes > 0 ? (
        <span data-rd-ajustes="selo-de-aba" className="rd-fs-11">
          {pendentes}
        </span>
      ) : null}
    </>
  );
}
