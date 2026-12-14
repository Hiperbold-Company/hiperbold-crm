/**
 * AS ABAS DO PAINEL DO CONTATO (oficial #5472, itens 7 a 10).
 *
 * O painel nasceu como UMA coluna: blocos empilhados, todos com o mesmo peso, e
 * o dado mais usado por quem vende — a etapa do negócio — lá embaixo, em
 * "Negócios recentes". Este módulo é a declaração única de ONDE cada bloco mora:
 * a aba (Resumo, Negócio, Atividade, Acervo) e a exceção do topo fixo (a
 * carteira). Nenhum componente repete essa lista, e nenhum bloco pode existir
 * fora dela — o `Record` abaixo é fechado no catálogo, então acrescentar módulo
 * sem dizer a aba não compila.
 *
 * ═══ A CARTEIRA É A ÚNICA FORA DAS ABAS ═══
 *
 * Ela sobe para o topo fixo, num seletor de uma linha (é o dado que responde "de
 * quem é este cliente?" antes de qualquer aba). Continua sendo um bloco do
 * catálogo — desligá-la em "Personalizar lateral" continua escondendo o bloco —,
 * e `noTopo` é o que diz à casca para desenhá-la acima da barra de abas em vez
 * de dentro de um painel.
 *
 * ═══ NO FORK, O CATÁLOGO NÃO É CONTÍGUO POR ABA ═══
 *
 * Diferente do oficial, a ordem padrão do fork (`MODULOS_DA_LATERAL`) intercala
 * blocos de abas diferentes (ex.: Atividade vem antes de Sobre a empresa).
 * Abaixo de `lg`, onde as abas não escondem nada, os quatro grupos aparecem
 * empilhados na ordem Resumo, Negócio, Atividade, Acervo — e, DENTRO de cada
 * grupo, na ordem que a pessoa escolheu em "Personalizar lateral".
 */

import { MODULOS_DA_LATERAL, type IdModuloDaLateral } from "./modulos-da-lateral";

/**
 * As quatro abas, na ordem de leitura. `rotulo` é a CHAVE do dicionário (o
 * texto em português, como em todo o resto do produto).
 */
export const ABAS_DO_CONTATO = [
  { id: "resumo", rotulo: "Resumo" },
  { id: "negocio", rotulo: "Negócio" },
  { id: "atividade", rotulo: "Atividade" },
  { id: "acervo", rotulo: "Acervo" },
] as const;

export type AbaDoContato = (typeof ABAS_DO_CONTATO)[number]["id"];

export interface LugarDoBloco {
  aba: AbaDoContato;
  /**
   * `true` só para a carteira: o bloco vive no topo fixo, fora de qualquer aba,
   * e por isso a casca não o desenha dentro de um painel.
   */
  noTopo?: boolean;
}

/**
 * O MAPA — a única fonte de "onde fica cada bloco". Fechado no catálogo: um
 * módulo novo sem aba aqui é erro de compilação, não bloco órfão na tela.
 */
export const LUGAR_DO_BLOCO: Record<IdModuloDaLateral, LugarDoBloco> = {
  contato: { aba: "resumo" },
  anotacoes: { aba: "resumo" },
  "tags-do-contato": { aba: "resumo" },
  // A carteira sobe para o topo fixo, no seletor de uma linha.
  carteira: { aba: "resumo", noTopo: true },

  anuncio: { aba: "negocio" },
  "perfil-enriquecido": { aba: "negocio" },
  demandas: { aba: "negocio" },
  tarefas: { aba: "negocio" },
  followup: { aba: "negocio" },
  memoria: { aba: "negocio" },
  roteiros: { aba: "negocio" },
  leads: { aba: "negocio" },
  compras: { aba: "negocio" },
  pedidos: { aba: "negocio" },

  atividade: { aba: "atividade" },
  acervo: { aba: "acervo" },
};

/** Os blocos de uma aba, na ordem do catálogo. */
export function blocosDaAba(aba: AbaDoContato): IdModuloDaLateral[] {
  return MODULOS_DA_LATERAL.filter((id) => LUGAR_DO_BLOCO[id].aba === aba && !LUGAR_DO_BLOCO[id].noTopo);
}

/** Os blocos do topo fixo (hoje só a carteira). */
export function blocosDoTopo(): IdModuloDaLateral[] {
  return MODULOS_DA_LATERAL.filter((id) => LUGAR_DO_BLOCO[id].noTopo === true);
}

/** A que aba o bloco pertence — inclusive os do topo, que declaram a sua. */
export function abaDoBloco(id: IdModuloDaLateral): AbaDoContato {
  return LUGAR_DO_BLOCO[id].aba;
}

/** Quantos blocos cada aba desenha — a conta que o teste e a revisão usam. */
export function contarBlocosPorAba(): Record<AbaDoContato, number> {
  const conta = { resumo: 0, negocio: 0, atividade: 0, acervo: 0 } as Record<AbaDoContato, number>;
  for (const id of MODULOS_DA_LATERAL) conta[LUGAR_DO_BLOCO[id].aba] += 1;
  return conta;
}
