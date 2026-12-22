/**
 * As contagens do Inbox numa passada só (oficial #5856, issue #4325 causa 1).
 *
 * ─── O que existia ───────────────────────────────────────────────────────────
 * `GET /api/v1/conversations/counts` montava SEIS consultas `count: 'exact'`
 * sobre `conversations` — fila, automático, minhas, todas, fechadas,
 * arquivadas — e o PostgREST pagava seis varreduras por requisição. "Todas",
 * "Fechadas" e "Arquivadas" crescem com o histórico inteiro, e a rota roda a
 * cada 30 s em toda tela aberta.
 *
 * ─── O que este módulo faz ───────────────────────────────────────────────────
 * Chama `fn_inbox_contagens` (migration 1234) com os filtros que a rota JÁ
 * calculou e devolve os mesmos seis números.
 *
 * ─── Forma do fork Hiperbold ─────────────────────────────────────────────────
 * O oficial devolve também a aba "Pessoal", o mapa por fila e o teto das
 * pastas — três recursos que o fork não tem. Aqui a função tem a forma da rota
 * do fork: os mesmos seis números, sem teto, "Todas" incluindo as arquivadas, e
 * o filtro "Aguardando resposta" (migration 1027) que só o fork tem. Mesmo nome
 * do oficial, assinatura diferente: um porte futuro da versão do oficial tem
 * de substituir esta, não somar uma sobrecarga.
 *
 * ─── O que ele NÃO faz ───────────────────────────────────────────────────────
 * Não reescreve régua nenhuma. Canais desativados, a lista de comandos da Fila e
 * a de status terminais viajam como PARÂMETRO, então o número sai igual por
 * construção. O contato pessoal a função exclui sozinha (migration 1290): a
 * lista de ids era cortada, e o badge contava o pessoal além do corte. O marcador (etiqueta) fica de fora: com
 * etiqueta escolhida a rota segue pelo caminho antigo, para não duplicar a
 * régua do marcador em SQL.
 */
import { CONVERSATION_TERMINAL_STATUSES } from "@/lib/schemas";

/** Nome da função no banco: um lugar só, para o teste poder procurá-lo. */
export const FUNCAO_DAS_CONTAGENS = "fn_inbox_contagens";

/** Tudo o que a rota decidiu — a função aplica, não reinterpreta. */
export interface FiltrosDaPassada {
  organizacao: string;
  canal: string | null;
  /** O atendente escolhido pelo gerente; "Minhas" o ignora. */
  atendente: string | null;
  /** "Aguardando resposta" ligado (`awaiting_reply` e não-grupo). */
  aguardando: boolean;
  soNaoLidas: boolean;
  /** Quem está olhando: decide "Minhas". */
  usuario: string;
  /** Conversas com convite de pé (#2848) — "Minhas" também as conta. */
  participadas: readonly string[];
  /** O conjunto de comandos que a aba Fila pede (`comandosDaFila`). */
  comandos: readonly string[];
  desativados: readonly string[];
}

/** Os mesmos seis números da resposta. */
export interface PlacarDaPassada {
  fila: number;
  automatico: number;
  mine: number;
  all: number;
  closed: number;
  archived: number;
}

/**
 * O mínimo de `supabase-js` que este módulo usa — para o teste poder passar um
 * dublê que só sabe responder ao `rpc`.
 */
export interface ClienteDaPassada {
  rpc(
    nome: string,
    argumentos: Record<string, unknown>,
  ): PromiseLike<{ data: unknown; error: { message: string } | null }>;
}

/** Os argumentos da função, por nome, como o PostgREST pede. */
export function parametrosDaPassada(filtros: FiltrosDaPassada): Record<string, unknown> {
  return {
    p_org: filtros.organizacao,
    p_canal: filtros.canal,
    p_atendente: filtros.atendente,
    p_aguardando: filtros.aguardando,
    p_so_nao_lidas: filtros.soNaoLidas,
    p_usuario: filtros.usuario,
    p_participadas: [...filtros.participadas],
    p_comandos: [...filtros.comandos],
    p_terminais: [...CONVERSATION_TERMINAL_STATUSES],
    p_desativados: [...filtros.desativados],
  };
}

/**
 * Confere a resposta e a traduz para o formato da rota.
 *
 * ⚠️ Fecha para o lado seguro: resposta fora do contrato vira `null` e a rota
 * responde 500, em vez de servir contagem inventada. Badge zerado é
 * indistinguível de "não há trabalho aqui".
 */
export function placarDaPassada(cru: unknown): PlacarDaPassada | null {
  if (!cru || typeof cru !== "object") return null;
  const objeto = cru as Record<string, unknown>;
  const campos = ["fila", "automatico", "mine", "all", "closed", "archived"] as const;
  const lidos = {} as PlacarDaPassada;
  for (const campo of campos) {
    const valor = objeto[campo];
    if (typeof valor !== "number" || !Number.isFinite(valor)) return null;
    lidos[campo] = valor;
  }
  return lidos;
}

/** UMA leitura para as seis abas. Devolve `{ erro }` em vez de lançar. */
export async function lerContagensEmUmaPassada(
  db: ClienteDaPassada,
  filtros: FiltrosDaPassada,
): Promise<{ placar: PlacarDaPassada } | { erro: string }> {
  const resposta = await db.rpc(FUNCAO_DAS_CONTAGENS, parametrosDaPassada(filtros));
  if (resposta.error) return { erro: resposta.error.message };
  const placar = placarDaPassada(resposta.data);
  if (!placar) return { erro: `${FUNCAO_DAS_CONTAGENS} respondeu fora do contrato` };
  return { placar };
}
