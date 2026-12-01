"use client";

import * as React from "react";

import { Button } from "@/components/ui/button";
import { useT } from "@/hooks/i18n/useT";
import { nomeDaCorDoTipo, corDoTipo, TOTAL_DE_CORES_DO_TIPO } from "@/lib/agenda/cor-do-tipo";
import { cn } from "@/lib/utils";

/**
 * O seletor de cor do TIPO de agendamento: paleta FECHADA (as oito posições de
 * `PALETA_DE_ETIQUETAS`) e "Sem cor". Mesmo desenho do seletor de setores — o
 * nome do tom é o rótulo acessível, porque cor nunca é o único portador de
 * sentido. `valor` é a posição 1..8, ou `null` para sem cor.
 */
export function SeletorDeCorDoTipo({
  valor,
  onChange,
  idDeTeste = "cor-do-tipo",
}: {
  valor: number | null;
  onChange: (posicao: number | null) => void;
  idDeTeste?: string;
}) {
  const t = useT();
  const posicoes = Array.from({ length: TOTAL_DE_CORES_DO_TIPO }, (_, i) => i + 1);
  return (
    <div className="flex flex-col gap-1 text-xs font-medium text-text-muted">
      <span id={`${idDeTeste}-rotulo`}>{t("Cor do tipo na agenda")}</span>
      <div
        role="group"
        aria-labelledby={`${idDeTeste}-rotulo`}
        data-testid={idDeTeste}
        className="flex flex-wrap items-center gap-2"
      >
        {posicoes.map((posicao) => (
          <button
            key={posicao}
            type="button"
            aria-pressed={valor === posicao}
            aria-label={t(nomeDaCorDoTipo(posicao) ?? String(posicao))}
            title={nomeDaCorDoTipo(posicao) ?? undefined}
            data-testid={`${idDeTeste}-${posicao}`}
            onClick={() => onChange(posicao)}
            className={cn(
              "size-11 rounded-full border-2 transition-transform lg:size-7",
              valor === posicao
                ? "border-foreground ring-2 ring-ring ring-offset-1 ring-offset-background"
                : "border-transparent hover:scale-110",
            )}
            style={{ backgroundColor: corDoTipo(posicao) ?? undefined }}
          />
        ))}
        <Button
          type="button"
          size="sm"
          variant={valor === null ? "default" : "outline"}
          aria-pressed={valor === null}
          data-testid={`${idDeTeste}-nenhuma`}
          onClick={() => onChange(null)}
        >
          {t("Sem cor")}
        </Button>
      </div>
      <span className="text-2xs font-normal">
        {t("Aparece como um ponto no compromisso e na legenda da agenda. Opcional.")}
      </span>
    </div>
  );
}

/**
 * Versão para formulário não controlado (o de edição lê um `FormData`): guarda a
 * escolha e a entrega num `<input type="hidden" name="color_slot">`. Vazio = sem cor.
 */
export function SeletorDeCorDoTipoNoFormulario({
  inicial,
  idDeTeste,
}: {
  inicial: number | null;
  idDeTeste?: string;
}) {
  const [valor, setValor] = React.useState<number | null>(inicial);
  return (
    <>
      <input type="hidden" name="color_slot" value={valor ?? ""} readOnly />
      <SeletorDeCorDoTipo valor={valor} onChange={setValor} idDeTeste={idDeTeste} />
    </>
  );
}
