/**
 * GET /api/v1/contacts/imports — histórico das importações de planilha de
 * CONTATOS da organização (aba "Importações" de Contatos).
 *
 * Rota própria, e não `GET /api/v1/imports`, por dois motivos: aquela fica
 * atrás do módulo B2B (`seModuloB2bDesligado` → 404) e se abre para `viewer`;
 * este histórico não depende do B2B e só aparece a quem pode importar
 * (`contatos.importar`), a mesma capacidade do botão "Importar CSV".
 *
 * Só `kind = 'contacts'`, só a organização da sessão. O nome de quem importou
 * sai do cadastro do membro; se não der para resolver, vem `null` e a tela mostra
 * um traço — o histórico nunca cai por causa do nome.
 */
import { randomUUID } from "node:crypto";

import { falhaInterna, ok } from "@/lib/api/wrappers";
import { exigirPermissao } from "@/lib/permissoes/servidor";
import { logger } from "@/lib/logger";
import { createAdminClient } from "@/lib/supabase/admin";
import { createClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";

const LIMITE = 50;

export interface LoteDeImportacaoDeContatos {
  id: string;
  filename: string;
  status: string;
  total_rows: number;
  successful_rows: number;
  failed_rows: number;
  conflict_rows: number;
  created_at: string;
  completed_at: string | null;
  /** Nome do membro que importou; `null` quando não dá para resolver. */
  created_by_name: string | null;
}

interface LinhaDoLote extends Omit<LoteDeImportacaoDeContatos, "created_by_name"> {
  created_by: string | null;
}

async function nomesDosMembros(orgId: string, ids: string[]): Promise<Map<string, string>> {
  const nomes = new Map<string, string>();
  if (ids.length === 0) return nomes;
  try {
    const admin = createAdminClient();
    // Só quem é (ou foi) membro DESTA organização tem o nome devolvido.
    const { data: vinculos } = await admin
      .from("user_organizations")
      .select("user_id")
      .eq("organization_id", orgId)
      .in("user_id", ids);
    const membros = ((vinculos ?? []) as Array<{ user_id: string }>).map((v) => v.user_id);
    await Promise.all(
      membros.map(async (id) => {
        const { data } = await admin.auth.admin.getUserById(id);
        const u = data?.user;
        const nome = (u?.user_metadata?.full_name as string | undefined) ?? u?.email ?? null;
        if (nome) nomes.set(id, nome);
      }),
    );
  } catch (e) {
    logger.warn("[contacts.imports] não resolvi o nome de quem importou", {
      organizationId: orgId,
      error: e instanceof Error ? e.message : String(e),
    });
  }
  return nomes;
}

export async function GET(): Promise<Response> {
  const requestId = randomUUID();
  const authz = await exigirPermissao("contatos.importar", { requestId, resource: "contacts" });
  if (!authz.ok) return authz.response;
  const orgId = authz.org.orgId;

  const supabase = await createClient();
  const { data, error } = await supabase
    .from("import_batches")
    .select(
      "id, filename, status, total_rows, successful_rows, failed_rows, conflict_rows, created_by, created_at, completed_at",
    )
    .eq("organization_id", orgId)
    .eq("kind", "contacts")
    .order("created_at", { ascending: false })
    .limit(LIMITE);
  if (error) return falhaInterna("internal_error", error, { requestId });

  const linhas = (data ?? []) as LinhaDoLote[];
  const autores = [...new Set(linhas.map((l) => l.created_by).filter((id): id is string => !!id))];
  const nomes = await nomesDosMembros(orgId, autores);

  const lotes: LoteDeImportacaoDeContatos[] = linhas.map(({ created_by, ...resto }) => ({
    ...resto,
    created_by_name: created_by ? (nomes.get(created_by) ?? null) : null,
  }));
  return ok(lotes, { requestId });
}
