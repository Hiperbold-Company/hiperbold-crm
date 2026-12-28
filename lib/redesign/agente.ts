import { useRedesign } from "@/lib/redesign/contexto";

/**
 * AS PEÇAS DO EDITOR DE AGENTE QUE O REDESIGN PINTA (fase 15: modo simples e
 * aba Desempenho, do oficial 1.132).
 *
 * Os componentes são os do porte, com os mesmos hooks, ações e `data-testid`;
 * com a chave ligada cada peça ganha `data-rd-agente="<peça>"`, e o bloco
 * `/* redesign: fase 15 — agente *\/` de `app/globals.css` (todo ele sob
 * `[data-redesign="ligado"]`) a desenha como o protótipo v2. A barra de modo é
 * a exceção: ligada, ela vira o seletor segmentado Simples | Avançado (mesma
 * ação, `alterarModoAvancado`), porque o v2 não tem o botão de texto do oficial.
 *
 * Desligada, o valor é `undefined` e o React não escreve atributo nenhum.
 */
export type PecaDoAgente =
  | "modo"
  | "seg"
  | "modo-ajuda"
  | "simples"
  | "cartao"
  | "grupo"
  | "titulo"
  | "aviso"
  | "erro"
  | "interruptor"
  | "consulta"
  | "consulta-ajuda"
  // Selos do seletor de modelo (faixa de custo e "Recomendado"), `SeloDeCusto.tsx`.
  | "selo"
  | "selo-recomendado"
  // Grade de horário do gatilho (item 161): a caixa, cada dia, a observação
  // ("termina terça, 08:00") e o resumo de uma linha. O aviso da conexão reusa "aviso".
  | "horario"
  | "horario-dia"
  | "horario-obs"
  | "horario-resumo"
  // Aba Teste (item 99, contato cadastrado): o painel, o seletor de modo (reusa
  // o CSS de `seg`), o cartão do contato, o aviso (reusa `aviso`) e a lista da busca.
  | "teste"
  | "teste-modo"
  | "teste-contato"
  | "teste-aviso"
  | "teste-busca"
  // Caixa de publicar: o quadro do que muda e o aviso de que o rascunho mudou.
  | "publicar"
  | "publicar-aviso";

export type MarcaDoAgente = (peca: PecaDoAgente) => PecaDoAgente | undefined;

export function marcaDoAgente(ligado: boolean): MarcaDoAgente {
  return (peca) => (ligado ? peca : undefined);
}

export function useMarcaDoAgente(): MarcaDoAgente {
  return marcaDoAgente(useRedesign());
}
