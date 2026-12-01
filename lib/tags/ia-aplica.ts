/**
 * "IA aplica sozinha" (C20 do v49, migration 1046) — a régua PURA.
 *
 * Cada entrada de `organizations.settings.tags` pode trazer `ia_aplica: true`.
 * Marcada, o agente de IA aplica a etiqueta sem perguntar; desmarcada (ou sem a
 * chave), ele só SUGERE, e a equipe aprova em IA › Sugestões. Etiqueta fora do
 * vocabulário da tela (curadas + sementes + em uso + regras) é recusada: a IA não
 * inventa nome.
 *
 * A regra vale só para o ator `ai_agent`, e só na empresa com o NOVO VISUAL
 * (`regraDaIaAtiva`): a coluna da tela e a fila em IA › Sugestões só existem
 * nele. No visual antigo a IA aplica como antes — sugestão que ninguém vê seria
 * etiqueta perdida. Pessoa e token de integração seguem aplicando como sempre.
 */
import { chaveDaEtiqueta } from "@/lib/tags/cor-da-etiqueta";

function entradasCuradas(settings: unknown): unknown[] {
  const lista = (settings as Record<string, unknown> | null | undefined)?.["tags"];
  return Array.isArray(lista) ? lista : [];
}

function nomeDaEntrada(entrada: unknown): string | null {
  if (typeof entrada === "string") return entrada.trim() || null;
  if (typeof entrada === "object" && entrada !== null) {
    const tag = (entrada as Record<string, unknown>)["tag"];
    return typeof tag === "string" && tag.trim() !== "" ? tag.trim() : null;
  }
  return null;
}

/**
 * A régua de "IA aplica sozinha" vale nesta empresa? A MESMA regra de
 * `redesignDaEmpresa` (`lib/redesign/chave.ts`): chave geral da instalação
 * (`REDESIGN_HIPERBOLD=ligado`) ou `settings.redesign.ligado === true`. Repetida
 * aqui porque `chave.ts` é `server-only` (lê cabeçalho e sessão) e esta régua
 * roda também no motor do agente, fora do Next.
 */
export function regraDaIaAtiva(settings: unknown, chaveGeral: unknown): boolean {
  if (chaveGeral === "ligado") return true;
  if (!settings || typeof settings !== "object") return false;
  const redesign = (settings as { redesign?: unknown }).redesign;
  if (!redesign || typeof redesign !== "object") return false;
  return (redesign as { ligado?: unknown }).ligado === true;
}

/** As etiquetas marcadas "IA aplica sozinha", pela chave canônica (`lower(trim)`). */
export function etiquetasQueAIaAplica(settings: unknown): Set<string> {
  const chaves = new Set<string>();
  for (const entrada of entradasCuradas(settings)) {
    if (typeof entrada !== "object" || entrada === null) continue;
    if ((entrada as Record<string, unknown>)["ia_aplica"] !== true) continue;
    const nome = nomeDaEntrada(entrada);
    if (nome) chaves.add(chaveDaEtiqueta(nome));
  }
  return chaves;
}

/**
 * O vocabulário que mora no próprio `settings`: a lista curada e as sementes
 * (`canonical_conversation_tags`). O que está só "em uso" ou só em regra exige
 * uma leitura do banco (`fn_vocabulario_de_tags_pagina`).
 */
export function chavesDoVocabularioEmSettings(settings: unknown): Set<string> {
  const chaves = new Set<string>();
  for (const entrada of entradasCuradas(settings)) {
    const nome = nomeDaEntrada(entrada);
    if (nome) chaves.add(chaveDaEtiqueta(nome));
  }
  const sementes = (settings as Record<string, unknown> | null | undefined)?.["canonical_conversation_tags"];
  if (Array.isArray(sementes)) {
    for (const s of sementes) if (typeof s === "string" && s.trim() !== "") chaves.add(chaveDaEtiqueta(s));
  }
  return chaves;
}

export interface EtiquetasDaIaClassificadas {
  /** Marcadas "IA aplica sozinha": entram direto. */
  aplicar: string[];
  /** No vocabulário, desmarcadas: viram sugestão para a equipe. */
  sugerir: string[];
  /** Fora do vocabulário: recusadas. */
  recusar: string[];
}

/** Separa o `add` do agente nas três saídas. Sem duplicata; mantém a ordem pedida. */
export function classificarEtiquetasDaIa(
  pedidas: readonly string[],
  iaAplica: ReadonlySet<string>,
  noVocabulario: ReadonlySet<string>,
): EtiquetasDaIaClassificadas {
  const saida: EtiquetasDaIaClassificadas = { aplicar: [], sugerir: [], recusar: [] };
  const vistas = new Set<string>();
  for (const tag of pedidas) {
    const chave = chaveDaEtiqueta(tag);
    if (chave === "" || vistas.has(chave)) continue;
    vistas.add(chave);
    if (iaAplica.has(chave)) saida.aplicar.push(tag);
    else if (noVocabulario.has(chave)) saida.sugerir.push(tag);
    else saida.recusar.push(tag);
  }
  return saida;
}
