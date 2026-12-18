/**
 * "IA aplica sozinha" (C20 do v49, migration 1046) — a régua PURA.
 *
 * As etiquetas marcadas moram num campo À PARTE, `organizations.settings.tags_ia_aplica`
 * (lista de chaves `chaveIaAplica`), e não na lista curada `settings.tags`: a marca
 * não gasta o teto da lista curada e não faz etiqueta nenhuma virar "do vocabulário".
 * Marcada, o agente de IA aplica a etiqueta sem perguntar; desmarcada, ele só
 * SUGERE, e a equipe aprova em IA › Sugestões. Etiqueta fora do vocabulário da tela
 * (curadas + sementes + em uso + regras) é recusada MESMO marcada: a marca de uma
 * etiqueta excluída não pode fazer a IA recriá-la.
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
 * (`REDESIGN_HIPERBOLD=ligado`) ou a empresa não ter `settings.redesign.ligado === false` (padrão: ligado). Repetida
 * aqui porque `chave.ts` é `server-only` (lê cabeçalho e sessão) e esta régua
 * roda também no motor do agente, fora do Next.
 */
export function regraDaIaAtiva(settings: unknown, chaveGeral: unknown): boolean {
  if (chaveGeral === "ligado") return true;
  if (!settings || typeof settings !== "object") return true;
  const redesign = (settings as { redesign?: unknown }).redesign;
  if (!redesign || typeof redesign !== "object") return true;
  return (redesign as { ligado?: unknown }).ligado !== false;
}

/**
 * A chave da marca: a MESMA normalização de `fn_definir_ia_aplica_etiqueta` e do
 * backfill da 1046 (`left(lower(btrim(nome)), 40)`). Corta por caractere (code
 * point), como o `left` do Postgres.
 */
export function chaveIaAplica(tag: string): string {
  return Array.from(tag.trim().toLowerCase()).slice(0, 40).join("");
}

/** As etiquetas marcadas "IA aplica sozinha" (`settings.tags_ia_aplica`), pela `chaveIaAplica`. */
export function etiquetasQueAIaAplica(settings: unknown): Set<string> {
  const chaves = new Set<string>();
  const lista = (settings as Record<string, unknown> | null | undefined)?.["tags_ia_aplica"];
  if (!Array.isArray(lista)) return chaves;
  for (const nome of lista) {
    if (typeof nome !== "string") continue;
    const chave = chaveIaAplica(nome);
    if (chave !== "") chaves.add(chave);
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
  /** No vocabulário e marcadas "IA aplica sozinha": entram direto. */
  aplicar: string[];
  /** No vocabulário, desmarcadas: viram sugestão para a equipe. */
  sugerir: string[];
  /** Fora do vocabulário (marcadas ou não): recusadas. */
  recusar: string[];
}

/**
 * Separa o `add` do agente nas três saídas. Sem duplicata; mantém a ordem pedida.
 * O vocabulário decide PRIMEIRO: a marca guardada à parte pode sobrar de uma
 * etiqueta excluída, e ela não autoriza a IA a recriar o nome.
 */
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
    if (!noVocabulario.has(chave)) saida.recusar.push(tag);
    else if (iaAplica.has(chaveIaAplica(tag))) saida.aplicar.push(tag);
    else saida.sugerir.push(tag);
  }
  return saida;
}
