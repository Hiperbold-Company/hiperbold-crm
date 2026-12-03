/**
 * Histórico das importações de planilha de CONTATOS: um lote em `import_batches`
 * com `kind = 'contacts'` por arquivo importado.
 *
 * Duas regras:
 *  - registrar o lote é ACESSÓRIO: nenhuma função daqui lança, e falha vira
 *    `logger.warn` — a importação já feita nunca cai por causa do histórico;
 *  - o cliente é o de serviço porque a RLS de `import_batches` exige `manager`
 *    para escrever, e `contatos.importar` pode ser dado a um agente. O filtro
 *    `organization_id` é MANUAL e vem da sessão, nunca do corpo.
 */
import { logger } from "@/lib/logger";
import { createAdminClient } from "@/lib/supabase/admin";

export interface ContadoresDoLote {
  /** Linhas de dados do arquivo (sem o cabeçalho). */
  total: number;
  /** Contatos criados. */
  criadas: number;
  /** Linhas com erro (inválidas ou que falharam ao gravar). */
  falhas: number;
  /** Linhas puladas por já existirem (duplicado/conflito). */
  conflitos: number;
}

/** Abre o lote; devolve o id, ou `null` se não foi possível (já logado). */
export async function abrirLoteDeContatos(opts: {
  organizationId: string;
  userId: string;
  filename: string;
  totalRows: number;
}): Promise<string | null> {
  try {
    const { data, error } = await createAdminClient()
      .from("import_batches")
      .insert({
        organization_id: opts.organizationId,
        kind: "contacts",
        filename: opts.filename,
        status: "processing",
        total_rows: opts.totalRows,
        created_by: opts.userId,
      })
      .select("id")
      .single();
    if (error || !data) {
      logger.warn("[contacts.import] não gravei o lote do histórico", {
        organizationId: opts.organizationId,
        errorCode: error?.code,
      });
      return null;
    }
    return (data as { id: string }).id;
  } catch (e) {
    logger.warn("[contacts.import] não gravei o lote do histórico", {
      organizationId: opts.organizationId,
      error: e instanceof Error ? e.message : String(e),
    });
    return null;
  }
}

/** Fecha o lote com os contadores finais. Nunca lança. */
export async function fecharLoteDeContatos(opts: {
  organizationId: string;
  batchId: string | null;
  contadores: ContadoresDoLote;
  status?: "completed" | "failed";
}): Promise<void> {
  if (!opts.batchId) return;
  try {
    const { error } = await createAdminClient()
      .from("import_batches")
      .update({
        status: opts.status ?? "completed",
        total_rows: opts.contadores.total,
        processed_rows: opts.contadores.total,
        successful_rows: opts.contadores.criadas,
        failed_rows: opts.contadores.falhas,
        conflict_rows: opts.contadores.conflitos,
        completed_at: new Date().toISOString(),
      })
      .eq("id", opts.batchId)
      .eq("organization_id", opts.organizationId)
      .eq("kind", "contacts");
    if (error) {
      logger.warn("[contacts.import] não fechei o lote do histórico", {
        organizationId: opts.organizationId,
        errorCode: error.code,
      });
    }
  } catch (e) {
    logger.warn("[contacts.import] não fechei o lote do histórico", {
      organizationId: opts.organizationId,
      error: e instanceof Error ? e.message : String(e),
    });
  }
}
