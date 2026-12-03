"use client";
/**
 * Confirmação da troca de tipo quando ela limpa a imagem ou o intervalo.
 *
 * O foco inicial é o "Cancelar" (o AlertDialog do Radix foca o cancelamento) e a
 * limpeza só vale quando a campanha é SALVA: cancelar aqui não perde nada.
 */
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { useT } from "@/hooks/i18n/useT";
import { Warning } from "@/lib/ui/icons";

import type { TipoDeCampanha } from "./TipoDaCampanha";

export interface PerdasDaTroca {
  imagem: boolean;
  /** O intervalo sorteado que será removido, em minutos. */
  intervalo: { de: string; ate: string } | null;
}

export function TrocaDeTipoDaCampanha({
  para,
  perdas,
  onCancelar,
  onConfirmar,
}: {
  /** `null` = diálogo fechado. */
  para: TipoDeCampanha | null;
  perdas: PerdasDaTroca;
  onCancelar: () => void;
  onConfirmar: () => void;
}) {
  const t = useT();
  return (
    <AlertDialog open={para !== null} onOpenChange={(aberto) => !aberto && onCancelar()}>
      <AlertDialogContent className="w-[calc(100%-1rem)]">
        <AlertDialogHeader>
          <AlertDialogTitle>
            {para === "oficial" ? t("Trocar para API Oficial?") : t("Trocar para API não oficial?")}
          </AlertDialogTitle>
          <AlertDialogDescription>
            {t("Isto será removido quando você salvar a campanha:")}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <ul className="space-y-2 text-sm">
          {perdas.imagem && (
            <li className="flex items-start gap-2">
              <Warning size={16} aria-hidden className="mt-0.5 shrink-0" />
              {t("A imagem anexada será removida.")}
            </li>
          )}
          {perdas.intervalo && (
            <li className="flex items-start gap-2">
              <Warning size={16} aria-hidden className="mt-0.5 shrink-0" />
              {t("O intervalo de {de} a {ate} minutos será removido.")
                .replace("{de}", perdas.intervalo.de)
                .replace("{ate}", perdas.intervalo.ate)}
            </li>
          )}
        </ul>
        <AlertDialogFooter className="gap-2">
          <AlertDialogCancel className="min-h-11 sm:min-h-0">{t("Cancelar")}</AlertDialogCancel>
          <AlertDialogAction variant="destructive" className="min-h-11 sm:min-h-0" onClick={onConfirmar}>
            {t("Trocar e limpar")}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
