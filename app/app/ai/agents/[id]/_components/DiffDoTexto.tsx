"use client";
import { diferencaDeTexto } from "@/lib/ai/agents/diferenca-de-texto";
import { useT } from "@/hooks/i18n/useT";
import { cn } from "@/lib/utils";

const CLASSE = {
  igual: "text-muted-foreground",
  saiu: "bg-destructive/10 text-destructive",
  entrou: "bg-success-bg text-success-fg",
} as const;
const SINAL = { igual: "", saiu: "−", entrou: "+" } as const;

/**
 * As instruções comparadas linha a linha, a MESMA comparação no Histórico e na
 * caixa de publicar. Quebra a linha em vez de rolar para o lado: um prompt é
 * texto corrido, e no celular a rolagem horizontal esconde a mudança.
 */
export function DiffDoTexto({ antes, depois }: { antes: string; depois: string }) {
  const t = useT();
  return (
    <div
      data-testid="diff-do-texto"
      tabIndex={0}
      role="group"
      aria-label={t("O que mudou nas instruções")}
      className="max-h-96 min-w-0 overflow-y-auto rounded-md border border-border/60 bg-muted/30 p-2 text-base leading-relaxed [overflow-wrap:anywhere]"
    >
      {diferencaDeTexto(antes, depois).map((linha, i) => {
        if (linha.tipo === "omitidas") {
          return (
            <span key={i} data-linha="omitidas" className="block py-1 text-center text-muted-foreground">
              {`… ${linha.quantas} ${t("linhas sem mudança")} …`}
            </span>
          );
        }
        const trecho = linha.tipo === "igual" ? undefined : linha.trecho;
        return (
          <span key={i} data-linha={linha.tipo} className={cn("relative block pr-1 pl-6", CLASSE[linha.tipo])}>
            {/* Coluna própria do sinal: a linha que quebra continua alinhada ao texto. */}
            <span aria-hidden data-sinal="" className="absolute top-0 left-1 w-4 text-center select-none">
              {SINAL[linha.tipo]}
            </span>
            {linha.tipo === "igual" ? null : (
              <span className="sr-only select-none">{linha.tipo === "entrou" ? t("entrou") : t("saiu")}: </span>
            )}
            <span data-texto="" className="block whitespace-pre-wrap">
              {trecho ? (
                <>
                  {trecho.antes}
                  {trecho.meio ? (
                    <strong className="font-bold underline underline-offset-4">{trecho.meio}</strong>
                  ) : null}
                  {trecho.depois}
                </>
              ) : (
                linha.texto || " "
              )}
            </span>
          </span>
        );
      })}
    </div>
  );
}
