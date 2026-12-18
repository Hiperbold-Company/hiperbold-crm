/**
 * O ÚLTIMO TOQUE DE ORIGEM — de onde a pessoa veio da ÚLTIMA vez que se cadastrou.
 *
 * Decisão do dono do produto (18/12/2026): quando quem já é lead se cadastra de novo, o CRM guarda
 * o primeiro toque E o último. O primeiro é o que sempre existiu (chaves planas do
 * `source_metadata` e os campos `utm_*` do negócio) e NUNCA é reescrito. O último mora numa chave
 * própria, `ultimo_toque`, dentro do `source_metadata` do negócio e do contato — jsonb, sem coluna
 * nova. Ausência da chave quer dizer "o último toque é o primeiro".
 *
 * O retrato é TROCADO inteiro a cada recadastro que traga dado de origem, nunca mesclado chave a
 * chave: misturar o `utm_source` de um envio com o `utm_campaign` de outro inventaria uma origem
 * que ninguém clicou. Envio sem nenhum dado de origem não grava nada (o último toque continua o
 * anterior).
 *
 * PURO. Quem grava é a rota de captação (`app/api/v1/webhooks/in/[token]/route.ts`).
 */

export const CHAVE_ULTIMO_TOQUE = "ultimo_toque";

/**
 * As ÚNICAS chaves de origem que o retrato guarda: lista fechada, sem `utm_*` livre — o envio é de
 * terceiro, e uma chave inventada (`utm_qualquer`) não tem leitor nem lugar na tela. Página: as
 * duas grafias que o bloco Origem já lê.
 */
export const CHAVES_DO_ULTIMO_TOQUE: ReadonlySet<string> = new Set([
  "utm_source",
  "utm_medium",
  "utm_campaign",
  "utm_content",
  "utm_term",
  "fbclid",
  "gclid",
  "page_url",
  "landing_page",
]);

/** Teto por valor e por retrato: o envio é de terceiro, e o jsonb do negócio não é depósito. */
const TETO_DO_VALOR = 500;
const TETO_DE_CHAVES = 20;

export type ToqueDeOrigem = Record<string, string>;

function ehChaveDeOrigem(chave: string): boolean {
  return CHAVES_DO_ULTIMO_TOQUE.has(chave);
}

function valorDeTexto(v: unknown): string | null {
  if (typeof v === "number" && Number.isFinite(v)) return String(v);
  if (typeof v !== "string") return null;
  const s = v.trim();
  return s === "" ? null : s.slice(0, TETO_DO_VALOR);
}

/**
 * Os dados de origem de um envio: as chaves de `CHAVES_DO_ULTIMO_TOQUE`. Procura em cada fonte na
 * ordem dada (a primeira com valor vence) e sem caixa (`UTM_Source` vale `utm_source`). Sem nada,
 * `null` — e nada é gravado.
 */
export function extrairToqueDeOrigem(...fontes: ReadonlyArray<Record<string, unknown> | null | undefined>): ToqueDeOrigem | null {
  const toque: ToqueDeOrigem = {};
  let quantas = 0;
  for (const fonte of fontes) {
    if (!fonte) continue;
    for (const [chaveCrua, valorCru] of Object.entries(fonte)) {
      const chave = chaveCrua.trim().toLowerCase();
      if (!ehChaveDeOrigem(chave) || chave in toque) continue;
      const valor = valorDeTexto(valorCru);
      if (valor === null) continue;
      if (quantas >= TETO_DE_CHAVES) break; // a lista fechada já cabe; o teto é só defesa
      toque[chave] = valor;
      quantas += 1;
    }
  }
  return quantas > 0 ? toque : null;
}

function objeto(v: unknown): Record<string, unknown> {
  return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
}

/**
 * O toque sem as chaves que a organização marcou como RESTRITAS (`publico: false`, o mesmo
 * critério do recorte da rota de origem). Restrita não é copiada para o último toque: o dado
 * continua só onde o recorte por papel já o protege. Sem nada sobrando, `null` — nada é gravado.
 */
export function semChavesRestritas(toque: ToqueDeOrigem, ehRestrita: (chave: string) => boolean): ToqueDeOrigem | null {
  const saida: ToqueDeOrigem = {};
  for (const [chave, valor] of Object.entries(toque)) if (!ehRestrita(chave)) saida[chave] = valor;
  return Object.keys(saida).length > 0 ? saida : null;
}

/**
 * O `source_metadata` com o último toque trocado. Todas as outras chaves ficam como estavam — a
 * prova de nascimento da Meta (`meta_capi_lead_birth_v1`) inclusive, que um gatilho do banco
 * recusa ver mudar.
 */
export function comUltimoToque(
  metadata: unknown,
  toque: ToqueDeOrigem,
  carimbo: { registradoEm: string; webhookSourceId: string; origemProvada: boolean },
): Record<string, unknown> {
  return {
    ...objeto(metadata),
    [CHAVE_ULTIMO_TOQUE]: {
      ...toque,
      registrado_em: carimbo.registradoEm,
      webhook_source_id: carimbo.webhookSourceId,
      // O envio veio com assinatura HMAC conferida? Quem lê a atribuição sabe o quanto confiar nela.
      origem_provada: carimbo.origemProvada,
    },
  };
}

/** O último toque gravado num `source_metadata`, só com as chaves de origem; `null` sem ele. */
export function lerUltimoToque(metadata: unknown): ToqueDeOrigem | null {
  const bruto = objeto(objeto(metadata)[CHAVE_ULTIMO_TOQUE]);
  const toque: ToqueDeOrigem = {};
  for (const [chave, v] of Object.entries(bruto)) {
    if (!ehChaveDeOrigem(chave)) continue;
    const valor = valorDeTexto(v);
    if (valor !== null) toque[chave] = valor;
  }
  return Object.keys(toque).length > 0 ? toque : null;
}

/** Quando o último toque foi registrado (ISO), ou `null`. */
export function instanteDoUltimoToque(metadata: unknown): string | null {
  return valorDeTexto(objeto(objeto(metadata)[CHAVE_ULTIMO_TOQUE]).registrado_em);
}

/**
 * Aplica um recorte de chaves (o de campo restrito, `recortarValores`) ao topo do
 * `source_metadata` E ao último toque aninhado. O recorte de topo não desce em objeto: sem o
 * segundo passo, a chave restrita (`utm_campaign`, por exemplo) vazaria pelo `ultimo_toque`.
 */
export function recortarComUltimoToque(metadata: unknown, recortar: (valores: unknown) => unknown): unknown {
  const topo = recortar(metadata);
  const t = objeto(topo);
  if (!(CHAVE_ULTIMO_TOQUE in t)) return topo;
  return { ...t, [CHAVE_ULTIMO_TOQUE]: recortar(t[CHAVE_ULTIMO_TOQUE]) };
}
