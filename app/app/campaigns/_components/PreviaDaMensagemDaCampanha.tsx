"use client";
/**
 * "Como a pessoa vai ver": a mensagem da campanha num balão de conversa, com a
 * imagem em cima e o texto (ou a legenda) embaixo.
 *
 * As variáveis saem pelo MESMO `renderizar` da preparação e do envio — não há
 * segunda rotina de troca —, com um nome de exemplo e a saudação da hora atual.
 * A saudação de verdade é a da hora do envio; a frase abaixo do balão diz isso.
 *
 * No número oficial o conteúdo é o do modelo aprovado: quem chama passa a
 * `PreviaDoModelo` como filho e o balão só emoldura (cabeçalho, corpo, rodapé e
 * botões continuam vindo do mesmo núcleo que monta o envio).
 */
import type { ReactNode } from "react";

import { useT } from "@/hooks/i18n/useT";
import { renderizar } from "@/lib/campanhas/renderizador";
import { useMarcaDaCampanha } from "@/lib/redesign/campanha";

/** O fuso do navegador, para a saudação do exemplo. */
function fusoDoNavegador(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || "America/Sao_Paulo";
  } catch {
    return "America/Sao_Paulo";
  }
}

/** O texto com as variáveis trocadas por um exemplo: o nome dado e a saudação da hora. */
export function textoDeExemplo(
  texto: string,
  nomeDeExemplo: string,
  agora: Date = new Date(),
  fuso: string = fusoDoNavegador(),
): string {
  return renderizar(texto, { nome: nomeDeExemplo }, { agora, fuso }).texto;
}

export function PreviaDaMensagemDaCampanha({
  texto = null,
  imagemUrl = null,
  children,
}: {
  /** O texto cru da campanha (com `{{variáveis}}`). Ignorado quando há `children`. */
  texto?: string | null;
  imagemUrl?: string | null;
  /** Conteúdo pronto (a prévia do modelo aprovado), no lugar de imagem + texto. */
  children?: ReactNode;
}) {
  const t = useT();
  const rd = useMarcaDaCampanha();
  const cru = (texto ?? "").trim();
  const exemplo = cru ? textoDeExemplo(cru, t("Maria Silva")) : "";

  return (
    <div className="space-y-2" data-testid="previa-da-mensagem" data-rd-campanha={rd("previa")}>
      <p className="text-sm font-medium">{t("Como a pessoa vai ver")}</p>
      <div className="flex justify-end rounded-xl bg-muted/40 p-3">
        <div
          className="max-w-[85%] min-w-0 space-y-2 rounded-2xl rounded-br-sm bg-primary/10 p-2 text-sm text-foreground shadow-sm"
          data-rd-campanha={rd("previa-balao")}
        >
          {children ?? (
            <>
              {imagemUrl && (
                // eslint-disable-next-line @next/next/no-img-element -- URL assinada/blob: o otimizador do Next não serve
                <img
                  src={imagemUrl}
                  alt={t("Imagem da mensagem")}
                  data-testid="previa-imagem"
                  className="max-h-60 w-full rounded-xl object-cover"
                />
              )}
              {exemplo ? (
                <p data-testid="previa-texto" className="px-1 whitespace-pre-wrap wrap-anywhere">
                  {exemplo}
                </p>
              ) : (
                <p className="px-1 text-muted-foreground">{t("A mensagem aparece aqui enquanto você escreve.")}</p>
              )}
            </>
          )}
        </div>
      </div>
      {!children && (
        <p className="text-xs text-muted-foreground">
          {t("Exemplo com um nome fictício. A saudação segue a hora do envio.")}
        </p>
      )}
    </div>
  );
}
