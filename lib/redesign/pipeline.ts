"use client";
import { useRedesign } from "@/lib/redesign/contexto";

/**
 * As peças da tela Pipeline que o redesign desenha (bloco `/* redesign: pipeline *\/`
 * de `app/globals.css`).
 */
export type PecaDoPipeline =
  | "tela"
  | "cabecalho"
  | "visoes"
  | "identidade"
  | "filtros"
  | "busca"
  | "mais-filtros"
  | "mais-filtros-lista"
  | "filtros-acoes"
  | "mais-acoes"
  | "mais-acoes-lista"
  | "resumo"
  | "quadro"
  | "coluna"
  | "coluna-topo"
  | "coluna-corpo"
  | "coluna-vazia"
  | "coluna-total"
  | "cartao"
  | "cartao-identidade"
  | "cartao-titulo"
  | "cartao-valor"
  | "cartao-sem-valor"
  | "cartao-rodape"
  | "cartao-agente"
  | "ficha"
  | "ficha-resumo"
  | "dossie-anotacoes"
  | "secao"
  | "vendas"
  | "venda-linha"
  | "ganhar-com-vendas"
  | "vendas-total"
  | "venda-registrar"
  | "venda-formulario"
  | "conversa"
  | "funis"
  | "chat-janela"
  | "chat-cabecalho"
  | "chat-pilula";

/**
 * Marca de uma peça da tela Pipeline: o valor de `data-rd-pipeline`, só com a
 * chave do redesign LIGADA. Desligada devolve `undefined`, e o React não
 * escreve o atributo — o DOM fica exatamente o de antes do redesign.
 */
export function useMarcaDoPipeline(): (peca: PecaDoPipeline) => PecaDoPipeline | undefined {
  const ligado = useRedesign();
  return (peca) => (ligado ? peca : undefined);
}
