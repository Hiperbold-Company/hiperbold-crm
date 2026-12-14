/**
 * CUSTO CONSERVADOR DE UMA CHAMADA SEM PREÇO (decisão do dono, 09/12/2026).
 *
 * Na chave da instalação a carteira desconta o maior entre os tokens ponderados e o custo real
 * (`lib/billing/tokens/franquia.ts`). Quando o modelo não tem preço nem na tabela do motor nem no
 * catálogo da instalação (`ai_models`/`ai_pricing`), o custo real é desconhecido — e contar zero
 * deixaria um modelo caro sair pelo preço do Luna. A regra: tratar a chamada como se fosse o modelo
 * MAIS CARO entre a lista liberada (`MODELOS_DA_INSTALACAO`) UNIDA aos 14 modelos com faixa de custo
 * (`IDS_COM_FAIXA`), componente a componente (a maior entrada, a maior saída e a maior leitura de
 * cache entre os que têm preço). Os 14 entram SEMPRE: uma lista só com o Luna não pode fazer um
 * modelo desconhecido sair pelo preço do Luna; o piso é o teto dos 14 (o Opus).
 *
 * O valor vai para `llm_calls.custo_estimado_cents`, NUNCA para `cost_cents`: o custo real continua
 * nulo ("nunca inventar 0", nem outro número), e o débito usa o estimado só quando o real falta.
 */
import { IDS_COM_FAIXA } from '@/lib/ai/faixa-de-custo';
import { LIBERA_TODOS } from '@/lib/ai/modelos-da-instalacao';

import { precoDoModelo, type TokenUsage } from './pricing';

interface PrecoMaximo {
  input: number;
  output: number;
  cacheRead: number;
}

function maximoDe(ids: readonly string[], em: Date): PrecoMaximo | null {
  const precos = ids
    .filter((id) => id !== LIBERA_TODOS)
    .map((id) => precoDoModelo(id, em))
    .filter((p): p is NonNullable<typeof p> => p !== undefined);
  if (precos.length === 0) return null;
  return {
    input: Math.max(...precos.map((p) => p.input)),
    output: Math.max(...precos.map((p) => p.output)),
    cacheRead: Math.max(...precos.map((p) => p.cacheRead)),
  };
}

/**
 * O preço por milhão (USD) do modelo mais caro entre a lista liberada e os 14 com faixa de custo,
 * componente a componente. Nunca abaixo do teto dos 14.
 */
export function precoDoMaisCaroDaLista(lista: readonly string[], em: Date = new Date()): PrecoMaximo {
  // `IDS_COM_FAIXA` sempre tem preço (tests/unit/faixa-de-custo.test.ts): o `!` não falha.
  return maximoDe([...lista, ...IDS_COM_FAIXA], em)!;
}

/**
 * O custo estimado, em centavos de dólar, da chamada sem preço. Gravação de cache é cobrada como
 * entrada (o maior preço de entrada é sempre maior ou igual ao de gravar na maioria dos modelos da
 * lista, e a diferença não muda a ordem de grandeza).
 */
export function custoConservadorCents(usage: TokenUsage, lista: readonly string[], em: Date = new Date()): number {
  const p = precoDoMaisCaroDaLista(lista, em);
  const lido = Math.max(0, usage.cacheReadTokens);
  const entrada = Math.max(0, usage.inputTokens - lido);
  const saida = Math.max(0, usage.outputTokens);
  const usd = (entrada * p.input + lido * p.cacheRead + saida * p.output) / 1_000_000;
  return usd * 100;
}
