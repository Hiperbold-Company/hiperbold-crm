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
import { useRedesign } from "@/lib/redesign/contexto";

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

/** Marcas invisíveis em volta de cada variável, para achar no texto pronto o que foi trocado. */
const ABRE = "\uE000";
const FECHA = "\uE001";
const VARIAVEL_NO_TEXTO = /\{\{(?![#/])[^{}]*\}\}/g;

/** Um pedaço do texto de exemplo: `variavel` = saiu da troca de uma `{{variável}}`. */
export interface PedacoDoExemplo {
  texto: string;
  variavel: boolean;
}

/**
 * O MESMO texto de `textoDeExemplo`, em pedaços, para o v2 sublinhar o que veio
 * das variáveis. Não há segunda rotina de troca: o `renderizar` roda sobre o texto
 * com marcas em volta de cada `{{…}}`. Se a junção dos pedaços não for idêntica ao
 * texto normal (algum caso que as marcas atrapalhem), devolve `null` e a prévia
 * mostra o texto inteiro, sem sublinhado.
 */
export function pedacosDoExemplo(
  texto: string,
  nomeDeExemplo: string,
  agora: Date = new Date(),
  fuso: string = fusoDoNavegador(),
): PedacoDoExemplo[] | null {
  const normal = textoDeExemplo(texto, nomeDeExemplo, agora, fuso);
  const marcado = renderizar(texto.replace(VARIAVEL_NO_TEXTO, (v) => ABRE + v + FECHA), { nome: nomeDeExemplo }, { agora, fuso }).texto;
  const pedacos: PedacoDoExemplo[] = [];
  let resto = marcado;
  while (resto.length > 0) {
    const i = resto.indexOf(ABRE);
    if (i < 0) {
      pedacos.push({ texto: resto, variavel: false });
      break;
    }
    const f = resto.indexOf(FECHA, i);
    if (f < 0) return null;
    if (i > 0) pedacos.push({ texto: resto.slice(0, i), variavel: false });
    pedacos.push({ texto: resto.slice(i + 1, f), variavel: true });
    resto = resto.slice(f + 1);
  }
  const junto = pedacos.map((p) => p.texto).join("");
  if (junto !== normal || junto.includes(ABRE) || junto.includes(FECHA)) return null;
  return pedacos.filter((p) => p.texto !== "");
}

/** A hora do balão (só no v2), como num chat: agora, em HH:MM. */
function horaDoBalao(agora: Date = new Date()): string {
  try {
    return new Intl.DateTimeFormat(undefined, { hour: "2-digit", minute: "2-digit" }).format(agora);
  } catch {
    return "";
  }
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
  const redesign = useRedesign();
  const cru = (texto ?? "").trim();
  const exemplo = cru ? textoDeExemplo(cru, t("Maria Silva")) : "";
  // Só no v2: o texto em pedaços (sublinhado no que veio das variáveis) e a hora.
  // Com a chave desligada nada disto entra no DOM.
  const pedacos = redesign && exemplo ? pedacosDoExemplo(cru, t("Maria Silva")) : null;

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
                  {pedacos
                    ? pedacos.map((p, i) =>
                        p.variavel ? (
                          <span key={i} data-rd-campanha={rd("previa-variavel")}>
                            {p.texto}
                          </span>
                        ) : (
                          p.texto
                        ),
                      )
                    : exemplo}
                </p>
              ) : (
                <p className="px-1 text-muted-foreground">{t("A mensagem aparece aqui enquanto você escreve.")}</p>
              )}
            </>
          )}
          {redesign && !children && (
            <span data-rd-campanha={rd("previa-hora")} suppressHydrationWarning>
              {horaDoBalao()}
            </span>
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
