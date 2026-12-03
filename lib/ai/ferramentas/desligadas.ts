/**
 * FERRAMENTAS DA IA DESLIGADAS PELA ORGANIZAÇÃO (Leva 4, migration 1050).
 *
 * Linha em `ai_tools_desligadas` = a ferramenta sai de TODOS os agentes da organização no turno:
 * a ponte (`pickToolsFromMcp`, campo `desligadas`) não a monta, sem mexer nos `tool_ids` das
 * versões. Apagar a linha liga de novo, e cada agente volta a ter o que a versão dele marca.
 *
 * Quais podem ser desligadas: as MESMAS que a tela IA › Ações lista (`podePedirConfirmacao` —
 * escrita do catálogo que o agente monta, fora agenda, harness e administração). Linha de um nome
 * que deixou de estar nessa lista (o catálogo mudou) é inerte: o leitor a descarta e a ferramenta
 * volta a valer, em vez de ficar desligada sem aparecer na tela para ser religada.
 *
 * Direção das falhas (a mesma de `lerFerramentasComConfirmacao`):
 * - tabela ausente (clone sem a 1050: 42P01 no Postgres, PGRST205 no PostgREST) = nenhuma desligada;
 * - outro erro de leitura SOBE: quem monta as ferramentas do turno já trata a falha (o turno segue
 *   sem as do catálogo e avisa a Central), o que nunca executa uma ferramenta que a organização
 *   desligou.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import { podePedirConfirmacao } from "@/lib/ai/confirmacao/ferramentas";
import { ehTabelaAusente } from "@/lib/ai/confirmacao/pendentes";

/** A ferramenta aparece na tela com a chave Ligar/Desligar? */
export function podeSerDesligada(nome: string): boolean {
  return podePedirConfirmacao(nome);
}

/** As ferramentas desligadas nesta organização (só as que podem ser desligadas). */
export async function lerFerramentasDesligadas(
  supabase: SupabaseClient,
  organizationId: string,
): Promise<Set<string>> {
  const { data, error } = await supabase
    .from("ai_tools_desligadas")
    .select("tool_name")
    .eq("organization_id", organizationId);
  if (error) {
    if (ehTabelaAusente(error)) return new Set();
    throw new Error(`ai_tools_desligadas: ${error.message}`);
  }
  return new Set(
    ((data ?? []) as Array<{ tool_name: string }>)
      .map((l) => l.tool_name)
      .filter((nome) => podeSerDesligada(nome)),
  );
}
