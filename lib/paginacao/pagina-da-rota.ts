import { z } from "zod";

/**
 * Paginação numerada de uma rota de lista (`?page=N&limit=M`). É OPCIONAL:
 * sem `page`, a rota segue o contrato antigo (lista com teto e `has_more`), e
 * quem já integra não vê diferença. Com `page`, a rota devolve a fatia pedida e
 * `meta.total`, contado com os MESMOS filtros da fatia (organização inclusa).
 */
const paginaDaRotaSchema = z.object({
  page: z.coerce.number().int().min(1).max(100_000),
  limit: z.coerce.number().int().min(1).max(100).default(20),
});

export interface PaginaDaRota {
  page: number;
  limit: number;
  /** Índices inclusivos para o `.range()` do PostgREST. */
  inicio: number;
  fim: number;
}

export type LeituraDaPagina = { ok: true; pagina: PaginaDaRota | null } | { ok: false; erro: string };

export function lerPaginaDaRota(params: URLSearchParams): LeituraDaPagina {
  if (!params.has("page")) return { ok: true, pagina: null };
  const r = paginaDaRotaSchema.safeParse({
    page: params.get("page"),
    limit: params.get("limit") ?? undefined,
  });
  if (!r.success) return { ok: false, erro: "page deve ser inteiro ≥ 1 e limit entre 1 e 100." };
  const { page, limit } = r.data;
  const inicio = (page - 1) * limit;
  return { ok: true, pagina: { page, limit, inicio, fim: inicio + limit - 1 } };
}

/** `meta` de uma página: total contado e se há mais adiante. */
export function metaDaPagina(pagina: PaginaDaRota, total: number) {
  return { total, has_more: pagina.page * pagina.limit < total };
}

/**
 * Página de uma lista formada por duas fontes em sequência (ex.: rascunhos de
 * IA que aguardam revisão, depois o resto). Devolve o intervalo inclusivo que
 * cabe a cada fonte, ou `null` quando a página não toca naquela fonte.
 */
export function intervalosDaPaginaPrioritaria(pagina: PaginaDaRota, prioritarias: number) {
  const inicio = pagina.inicio;
  const fim = pagina.fim + 1;
  const ip = Math.min(inicio, prioritarias);
  const fp = Math.min(fim, prioritarias);
  const ir = Math.max(0, inicio - prioritarias);
  const fr = Math.max(0, fim - prioritarias);
  return {
    prioritarias: fp > ip ? ([ip, fp - 1] as const) : null,
    restantes: fr > ir ? ([ir, fr - 1] as const) : null,
  };
}
