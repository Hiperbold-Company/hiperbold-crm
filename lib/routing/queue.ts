/**
 * Snapshot da fila de atendimento por org (G6-01, crm_get_queue_status).
 *
 * "Fila" canônica = conversas SEM dono e status='open' (mesma definição do badge
 * `unassigned` em /conversations/counts e da aba fila do InboxLayout — o número
 * que o manager vê é o mesmo). Read-only; org-scoping explícita em toda query.
 *
 * ─── A espera é `awaiting_since`, a mesma da lista (issue #990) ──────────────
 *
 * A régua era `last_inbound_at`, que é reescrita a cada mensagem do cliente
 * (`fn_mark_conversation_message`, migration 0267) — o cliente que insiste
 * reiniciava a própria espera. Aqui isso tinha uma consequência própria: o
 * `avg_wait_seconds` que o gerente lê no painel caía quando alguém voltava a
 * escrever, ou seja, o painel dizia que a fila estava MELHORANDO exatamente no
 * momento em que o cliente mais estava esperando.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import { orgTemAutomatico } from "@/lib/ai/agents/org-tem-automatico";
import { ORDEM_DA_ESPERA, comandosDaFila } from "@/lib/inbox/comando-da-conversa";
import { logger } from "@/lib/logger";
import { TAMANHO_DA_PAGINA, lerPorCursor } from "@/lib/supabase/pagina";

import { loadEligibleAttendants } from "./eligibles";

/**
 * Payload do crm_get_queue_status:
 * - queue_size: nº de conversas na fila (unassigned ∧ status='open').
 * - avg_wait_seconds: média de (now − awaiting_since) das conversas na fila, em
 *   segundos, arredondada. 0 quando a fila está vazia; conversa sem
 *   awaiting_since conta como espera 0.
 * - online_eligible_count: atendentes elegíveis AGORA (disponível ∧ horário ∧
 *   com folga de capacidade) — quem pode puxar da fila neste instante.
 */
export interface QueueStatus {
  queue_size: number;
  avg_wait_seconds: number;
  online_eligible_count: number;
}

/**
 * LANÇA quando a fila não pôde ser lida (como já faz a leitura dos elegíveis):
 * um snapshot com zero diria "ninguém esperando" no lugar de "não sei".
 */
export async function getQueueStatus(
  supabase: SupabaseClient,
  organizationId: string,
  now: Date,
): Promise<QueueStatus> {
  const naFila = comandosDaFila(await orgTemAutomatico(supabase, organizationId));
  // Paginada: o PostgREST corta a resposta em 1.000 linhas sem erro, e a fila
  // maior que isso aparecia com 1.000 e com a média de um pedaço dela.
  const { linhas: rows, erro } = await lerPorCursor<{ id: string; awaiting_since: string | null }>((ultima) => {
    const consulta = supabase
      .from("conversations")
      .select("id, awaiting_since")
      .eq("organization_id", organizationId)
      .in("comando_da_conversa", naFila)
      .order("id", { ascending: true })
      .limit(TAMANHO_DA_PAGINA);
    return ultima ? consulta.gt("id", ultima.id) : consulta;
  });
  if (erro !== null) {
    logger.error("[routing/queue] a fila não foi lida", {
      organization_id: organizationId,
      error: erro,
    });
    throw new Error(`queue_read_failed: ${erro}`);
  }

  const queueSize = rows.length;

  let totalWaitMs = 0;
  for (const r of rows) {
    if (r.awaiting_since) {
      const waited = now.getTime() - new Date(r.awaiting_since).getTime();
      if (waited > 0) totalWaitMs += waited;
    }
  }
  const avgWaitSeconds = queueSize === 0 ? 0 : Math.round(totalWaitMs / queueSize / 1000);

  const eligibles = await loadEligibleAttendants(supabase, organizationId, now, { kind: "organization_summary" });

  return {
    queue_size: queueSize,
    avg_wait_seconds: avgWaitSeconds,
    online_eligible_count: eligibles.length,
  };
}

/**
 * Mapa id→posição (1-based) da fila de atendimento, na MESMA fonte e ordenação
 * que o inbox vê (G5-03 / gov-5d): sem dono ∧ status='open', ordenado por
 * `ORDEM_DA_ESPERA` — `awaiting_since` ASC (nulls last), tiebreak id ASC. O
 * número que a tool MCP devolve é EXATAMENTE o índice desta lista — bate com a
 * posição da fila do atendente. Uma query só (a fila é limitada) — evita N+1 numa
 * listagem.
 *
 * `null` quando a leitura falhou: mapa vazio é fila vazia, e não é isso que se
 * sabe. Não lança, porque o número é um complemento da conversa: sem ele, a
 * lista da Fila e as tools continuam respondendo.
 */
export async function getQueuePositions(
  supabase: SupabaseClient,
  organizationId: string,
): Promise<Map<string, number> | null> {
  const naFila = comandosDaFila(await orgTemAutomatico(supabase, organizationId));
  const { data, error } = await supabase
    .from("conversations")
    .select("id")
    .eq("organization_id", organizationId)
    .in("comando_da_conversa", naFila)
    .order(ORDEM_DA_ESPERA.coluna, ORDEM_DA_ESPERA.opcoes)
    .order("id", { ascending: true });
  if (error) {
    logger.error("[routing/queue] as posições da fila não foram lidas", {
      organization_id: organizationId,
      error: error.message,
    });
    return null;
  }

  const rows = (data ?? []) as Array<{ id: string }>;
  const map = new Map<string, number>();
  rows.forEach((r, i) => map.set(r.id, i + 1));
  return map;
}

/**
 * Posição de uma conversa na fila de espera humana (handoff v2 fallback).
 * Conta as conversas sem dono aguardando (status open|pending) cujo
 * `awaiting_since` é ≤ ao da conversa alvo — 1-based, incluindo ela mesma
 * (o mais antigo aguardando = posição 1). `awaiting_since` ausente ⇒ usa `now`
 * (recém-chegada, vai ao fim).
 *
 * O referencial tem de ser o MESMO que ordena a lista (`ORDEM_DA_ESPERA`): com
 * `last_inbound_at` aqui, o cliente que insistia ouvia uma posição contada por
 * outro relógio que o da fila que o atendente vê (#990).
 *
 * `null` quando a leitura não respondeu: posição 1 é a de quem espera há mais
 * tempo, e não pode ser o nome de uma falha. Não lança, porque quem chama já
 * registrou a passagem e a conversa já está na fila.
 */
export async function getQueuePosition(
  supabase: SupabaseClient,
  organizationId: string,
  awaitingSince: string | null,
  now: Date,
): Promise<number | null> {
  const naFila = comandosDaFila(await orgTemAutomatico(supabase, organizationId));
  const ref = awaitingSince ?? now.toISOString();
  const { count, error } = await supabase
    .from("conversations")
    .select("id", { count: "exact", head: true })
    .eq("organization_id", organizationId)
    .in("comando_da_conversa", naFila)
    .lte("awaiting_since", ref);
  if (error || count === null) {
    logger.error("[routing/queue] a posição na fila não foi lida", {
      organization_id: organizationId,
      error: error?.message ?? "sem contagem",
    });
    return null;
  }
  return count;
}

/**
 * Anexa a cada conversa a sua POSIÇÃO NA FILA DE ESPERA (`queue_position`, 1-based).
 *
 * A lista da aba Fila passou a sair da mais recente para a mais antiga, como as
 * outras abas (lote 2026-10-22). Com isso o índice da linha deixou de ser a ordem
 * de atendimento — e o "1º, 2º…" não pode ser o índice: ele continua dizendo quem
 * atender primeiro (o mais antigo na espera é o 1º, mesmo aparecendo embaixo), e
 * sai de `getQueuePositions`, a MESMA conta que a tool MCP devolve e que o cliente
 * ouve no WhatsApp. Funciona com "carregar mais": a posição é da fila inteira, não
 * da página.
 *
 * `null` quando a conversa não está no mapa (saiu da fila entre as duas leituras,
 * ou a fila passou do teto de linhas do PostgREST) e quando a leitura das posições
 * falhou: a linha aparece na Fila, sem número.
 */
export async function comPosicaoNaFila<T extends { id: string }>(
  supabase: SupabaseClient,
  organizationId: string,
  conversas: T[],
): Promise<Array<T & { queue_position: number | null }>> {
  if (conversas.length === 0) return [];
  const mapa = await getQueuePositions(supabase, organizationId);
  return conversas.map((c) => ({ ...c, queue_position: mapa?.get(c.id) ?? null }));
}
