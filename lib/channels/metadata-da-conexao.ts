import type { SupabaseClient } from "@supabase/supabase-js";

/** Leituras + gravações antes de desistir (cada disputa perdida relê a linha). */
const TENTATIVAS = 4;

type Metadata = Record<string, unknown>;

export type ResultadoDaAlteracao =
  /** `linha` traz as `colunas` pedidas, como estavam na leitura que valeu. */
  | { desfecho: "gravou" | "manteve"; linha: Record<string, unknown> }
  | { desfecho: "falhou"; motivo: string };

/**
 * Lê `channel_sessions.metadata`, decide a mudança e grava, sem apagar escrita alheia.
 *
 * O `metadata` guarda, entre outras coisas, a restrição da IA (`ai_gate`,
 * `ai_test_phone_numbers`), e vários lugares o regravam INTEIRO. Duas regras aqui:
 *
 *   - leitura que falha ou não acha a linha NÃO grava: tratar o erro como
 *     `metadata` vazio apagava a restrição e liberava a IA para todos;
 *   - a gravação é CONDICIONAL ao `updated_at` lido: o gatilho
 *     `trg_channel_sessions_updated_at` o troca em todo UPDATE, então linha mudada
 *     no meio devolve zero linhas, e aqui se relê e se decide de novo. O valor vai
 *     e volta como TEXTO: passar por `Date` cortaria os microssegundos e a
 *     condição nunca casaria.
 *
 * `decidir` recebe uma cópia do `metadata` atual e devolve o novo inteiro, ou
 * `"manter"`. Pode rodar mais de uma vez. O que ela lançar sobe para quem chamou.
 */
export async function alterarMetadataDaConexao(
  db: SupabaseClient,
  conexao: { id: string; organization_id: string },
  decidir: (atual: Metadata) => Metadata | "manter" | Promise<Metadata | "manter">,
  opcoes: {
    colunas?: readonly string[];
    soNaoArquivada?: boolean;
    /** Outras colunas gravadas no MESMO update do `metadata`. */
    gravarJunto?: Record<string, unknown>;
  } = {},
): Promise<ResultadoDaAlteracao> {
  const colunas = ["metadata", "updated_at", ...(opcoes.colunas ?? [])].join(", ");
  let motivo = "";
  for (let tentativa = 0; tentativa < TENTATIVAS; tentativa++) {
    let leitura = db
      .from("channel_sessions")
      .select(colunas)
      .eq("id", conexao.id)
      .eq("organization_id", conexao.organization_id);
    if (opcoes.soNaoArquivada) leitura = leitura.is("archived_at", null);
    const { data, error } = await leitura.maybeSingle();
    if (error) {
      motivo = error.message;
      continue;
    }
    if (!data) return { desfecho: "falhou", motivo: "conexão não encontrada" };
    const linha = data as unknown as Record<string, unknown>;

    const novo = await decidir({ ...((linha.metadata ?? {}) as Metadata) });
    if (novo === "manter") return { desfecho: "manteve", linha };

    const { data: gravada, error: erroDeEscrita } = await db
      .from("channel_sessions")
      .update({ ...opcoes.gravarJunto, metadata: novo })
      .eq("id", conexao.id)
      .eq("organization_id", conexao.organization_id)
      .eq("updated_at", linha.updated_at as string)
      .select("id")
      .maybeSingle();
    if (erroDeEscrita) motivo = erroDeEscrita.message;
    else if (gravada) return { desfecho: "gravou", linha };
    else motivo = "a linha mudou entre a leitura e a gravação";
  }
  return { desfecho: "falhou", motivo };
}
