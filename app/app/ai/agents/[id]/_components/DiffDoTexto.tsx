"use client";
import { diferencaDeTexto } from "@/lib/ai/agents/diferenca-de-texto";
import { useT } from "@/hooks/i18n/useT";
import { cn } from "@/lib/utils";

const CLASSE = {
  igual: "text-muted-foreground",
  saiu: "bg-destructive/10 text-destructive",
  entrou: "bg-success-bg text-success-fg",
} as const;
const SINAL = { igual: "  ", saiu: "- ", entrou: "+ " } as const;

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
      className="max-h-96 min-w-0 overflow-y-auto rounded-md border border-border/60 bg-muted/30 p-2 text-base leading-relaxed [overflow-wrap:anywhere] whitespace-pre-wrap"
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
          <span key={i} data-linha={linha.tipo} className={cn("block px-1", CLASSE[linha.tipo])}>
            {SINAL[linha.tipo]}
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
        );
      })}
    </div>
  );
}
