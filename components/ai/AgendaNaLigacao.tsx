"use client";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { useT } from "@/hooks/i18n/useT";
import { useRedesign } from "@/lib/redesign/contexto";

/** Chave "marcar e remarcar horários na ligação" do editor de agente de voz. */
export function AgendaNaLigacao({
  checked,
  onCheckedChange,
  disabled,
}: {
  checked: boolean;
  onCheckedChange: (v: boolean) => void;
  disabled?: boolean;
}) {
  const t = useT();
  const redesign = useRedesign();
  return (
    <>
      {redesign ? (
        <div className="space-y-2 border-t pt-4" data-rd-voz="agenda">
          <div className="flex items-start justify-between gap-4">
            <div className="flex-1 space-y-1">
              <Label htmlFor="agenda_na_ligacao">
                {t("Marcar e remarcar horários na ligação")}
              </Label>
              <p className="text-xs text-muted-foreground">
                {t(
                  "Ligado, o agente consulta a agenda e marca ou remarca horários enquanto fala com o cliente. Antes de gravar, ele lê o dia e a hora e só marca depois que a pessoa disser sim.",
                )}
              </p>
            </div>
            <Switch
              id="agenda_na_ligacao"
              checked={checked}
              onCheckedChange={onCheckedChange}
              disabled={disabled}
            />
          </div>
          <p className="rounded-md bg-muted px-3 py-2 text-xs text-muted-foreground">
            <span className="font-semibold text-text">{t("Limites:")}</span>{" "}
            {t(
              "Vale só para quem já estava no cadastro antes de ligar (contato criado por uma ligação não conta), e em cada ligação ele marca ou remarca no máximo 2 vezes. Desligado, o agente não mexe na agenda.",
            )}
          </p>
        </div>
      ) : (
        <div className="space-y-1 border-t pt-4">
          <div className="flex items-center gap-3">
            <Switch
              id="agenda_na_ligacao"
              checked={checked}
              onCheckedChange={onCheckedChange}
              disabled={disabled}
            />
            <Label htmlFor="agenda_na_ligacao">{t("Marcar e remarcar horários na ligação")}</Label>
          </div>
          <p className="text-xs text-muted-foreground">
            {t(
              "Ligado, o agente consulta a agenda e marca ou remarca horários enquanto fala com o cliente. Antes de gravar, ele lê o dia e a hora e só marca depois que a pessoa disser sim. Vale só para quem já estava no cadastro antes de ligar (contato criado por uma ligação não conta), e em cada ligação ele marca ou remarca no máximo 2 vezes. Desligado, o agente não mexe na agenda.",
            )}
          </p>
        </div>
      )}
    </>
  );
}
