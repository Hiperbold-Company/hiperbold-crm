"use client";

/**
 * O campo Capacidade da Equipe. O banco aceita de 1 a 1000: valor fora disso avisa e VOLTA ao que está salvo,
 * em vez de ficar na tela como se tivesse valido.
 */
import { toast } from "sonner";

import { Input } from "@/components/ui/input";
import { useT } from "@/hooks/i18n/useT";

export function CampoDeCapacidade({
  valor,
  rotulo,
  desligado,
  onSalvar,
  className,
  marca,
}: {
  valor: number;
  rotulo: string;
  desligado: boolean;
  onSalvar: (capacidade: number) => void;
  className?: string;
  /** `data-rd-ajustes` do tema novo, que pinta o campo por CSS. */
  marca?: string;
}) {
  const t = useT();
  const props = {
    type: "number",
    min: 1,
    max: 1000,
    defaultValue: valor,
    disabled: desligado,
    "aria-label": rotulo,
    className,
    onBlur: (e: React.FocusEvent<HTMLInputElement>) => {
      const novo = Number(e.target.value);
      if (Number.isInteger(novo) && novo >= 1 && novo <= 1000) {
        if (novo !== valor) onSalvar(novo);
        return;
      }
      e.target.value = String(valor);
      toast.error(
        t("A capacidade vai de 1 a 1000. Para a pessoa não receber nada, desligue “Recebe atendimento”."),
      );
    },
  } as const;
  return marca ? <input {...props} data-rd-ajustes={marca} /> : <Input {...props} />;
}
