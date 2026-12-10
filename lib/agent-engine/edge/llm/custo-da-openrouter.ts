/**
 * O CUSTO REAL QUE A OPENROUTER DEVOLVE (auditoria de 09/12/2026, B3).
 *
 * Na chave da instalação a carteira desconta o maior entre os tokens ponderados e o custo real
 * (`lib/billing/tokens/franquia.ts`). A tabela de preços (`pricing.ts`) é uma cópia que envelhece; a
 * OpenRouter diz, em toda resposta de chat/completions, quanto cobrou: `usage.cost`, em créditos, e
 * "a moeda base dos créditos é o dólar americano" (openrouter.ai/docs/faq). Conferido em
 * openrouter.ai/docs/use-cases/usage-accounting em 09/12/2026: o campo vem SEMPRE, sem parâmetro
 * nenhum — `usage: { include: true }` está depreciado e "não tem efeito", por isso não é enviado.
 *
 * O `@ai-sdk/openai` valida o `usage` com um schema que não tem `cost` e o descarta (o `usage.raw`
 * do SDK chega sem ele). Por isso o custo é lido no TRANSPORTE: `comMedidorDeCusto` envolve o fetch
 * da fábrica `openrouter` e lê a resposta (JSON, ou o último `usage` do stream SSE) sem tocar no
 * que o SDK recebe. Um laço de ferramentas faz várias requisições: o medidor soma todas.
 *
 * BYOK na conta da OpenRouter (`usage.is_byok`): o `cost` é só a taxa da OpenRouter, e o provedor
 * cobra à parte `cost_details.upstream_inference_cost`; as duas parcelas somam.
 *
 * Só vale como custo real quando TODA resposta trouxe o custo: com uma que não trouxe, o total é
 * parcial, e o motor volta à tabela de preços (`custoMedidoCents` devolve nulo).
 */

export interface MedidorDeCusto {
  /** Respostas de chat que passaram pelo transporte. */
  respostas: number;
  /** Delas, quantas trouxeram `usage.cost`. */
  comCusto: number;
  /** Soma, em dólares. */
  usd: number;
  /** Leituras em andamento (stream ainda sendo lido em paralelo ao SDK). */
  pendentes: Promise<void>[];
}

export function novoMedidorDeCusto(): MedidorDeCusto {
  return { respostas: 0, comCusto: 0, usd: 0, pendentes: [] };
}

function numero(v: unknown): number | null {
  return typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : null;
}

/** O custo, em dólares, de um objeto `usage` da OpenRouter. Sem `cost` numérico: nulo. */
export function custoDoUsage(usage: unknown): number | null {
  if (usage === null || typeof usage !== 'object') return null;
  const u = usage as { cost?: unknown; is_byok?: unknown; cost_details?: { upstream_inference_cost?: unknown } | null };
  const cost = numero(u.cost);
  if (cost === null) return null;
  if (u.is_byok === true) return cost + (numero(u.cost_details?.upstream_inference_cost) ?? 0);
  return cost;
}

/** O custo do último bloco `data:` de um stream SSE que trouxe `usage.cost`. */
export function custoDoStreamSse(texto: string): number | null {
  let achado: number | null = null;
  for (const linha of texto.split('\n')) {
    const l = linha.trim();
    if (!l.startsWith('data:')) continue;
    const dado = l.slice(5).trim();
    if (dado === '' || dado === '[DONE]' || !dado.includes('"cost"')) continue;
    try {
      const c = custoDoUsage((JSON.parse(dado) as { usage?: unknown }).usage);
      if (c !== null) achado = c;
    } catch {
      // Bloco que não é JSON: ignora, o resto do stream pode trazer o custo.
    }
  }
  return achado;
}

function registrar(medidor: MedidorDeCusto, usd: number | null): void {
  if (usd === null) return;
  medidor.comCusto += 1;
  medidor.usd += usd;
}

/**
 * Envolve o fetch da OpenRouter: devolve ao SDK a resposta intacta e lê o custo numa cópia. Nunca
 * lança por causa da medição: medir é telemetria, e uma falha aqui só deixa o custo sem medida.
 */
export function comMedidorDeCusto(inner: typeof fetch, medidor: MedidorDeCusto): typeof fetch {
  return async (input, init) => {
    const res = await inner(input, init);
    if (!res.ok || res.body === null) return res;
    medidor.respostas += 1;
    const tipo = res.headers.get('content-type') ?? '';
    try {
      if (tipo.includes('text/event-stream')) {
        const [paraOSdk, paraOMedidor] = res.body.tee();
        medidor.pendentes.push(
          new Response(paraOMedidor)
            .text()
            .then((texto) => registrar(medidor, custoDoStreamSse(texto)))
            .catch(() => undefined),
        );
        return new Response(paraOSdk, { status: res.status, statusText: res.statusText, headers: res.headers });
      }
      medidor.pendentes.push(
        res
          .clone()
          .json()
          .then((json: unknown) => registrar(medidor, custoDoUsage((json as { usage?: unknown } | null)?.usage)))
          .catch(() => undefined),
      );
    } catch {
      // Corpo já consumido ou tee indisponível: segue sem medir.
    }
    return res;
  };
}

/**
 * O custo medido, em CENTAVOS de dólar, depois de todas as leituras terminarem. Nulo quando nenhuma
 * resposta passou pelo medidor, ou quando alguma não trouxe o custo (total parcial não é custo real).
 */
export async function custoMedidoCents(medidor: MedidorDeCusto | null | undefined): Promise<number | null> {
  if (!medidor) return null;
  await Promise.all(medidor.pendentes);
  if (medidor.respostas === 0 || medidor.comCusto < medidor.respostas) return null;
  return medidor.usd * 100;
}
