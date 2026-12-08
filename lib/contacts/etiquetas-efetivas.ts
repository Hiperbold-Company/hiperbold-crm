import { normalizarTags } from "@/lib/contacts/tag-normalizada";

/**
 * As etiquetas EFETIVAS de um negócio: as do CONTATO dele somadas às do próprio
 * negócio, normalizadas (`normalizarTags`: aparar, minúsculas, cortar em 40,
 * descartar vazio, sem repetir), contato primeiro.
 *
 * É o espelho, em TypeScript, do campo calculado `public.tags_efetivas(crm_leads)`
 * (migration 1180) — parte 1 da unificação das etiquetas no contato (decisão do
 * dono). Só LEITURA. Desde a parte 2a, quem grava etiqueta de um negócio COM
 * contato grava no contato (`lib/tags/etiquetas-do-contato.ts`), e o PATCH do
 * negócio compara a lista que recebe com ESTA (a que o cliente viu); negócio sem
 * contato segue gravando em `crm_leads.tags`.
 *
 * Negócio sem contato: só as do negócio, normalizadas.
 */
export function etiquetasEfetivas(
  doContato: readonly string[] | null | undefined,
  doNegocio: readonly string[] | null | undefined,
): string[] {
  const contato = Array.isArray(doContato) ? doContato : [];
  const negocio = Array.isArray(doNegocio) ? doNegocio : [];
  return normalizarTags([...contato, ...negocio].filter((t): t is string => typeof t === "string"));
}
