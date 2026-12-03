import "server-only";

import { loadAuthUser, orgAtivaSemPortao } from "@/lib/auth/server";
import { nomesDosAtendentes } from "@/lib/users/nome-do-atendente";
import { createAdminClient } from "@/lib/supabase/admin";

/** Teto de nomes no cartão: é uma dica de a quem pedir, não a lista da equipe. */
export const MAXIMO_DE_ADMINISTRADORES = 5;

/**
 * Quem pode liberar uma tela bloqueada por papel: SÓ O NOME dos administradores
 * da empresa ATIVA de quem está logado. Nunca e-mail, telefone ou outra empresa.
 *
 * - A empresa vem da sessão (`orgAtivaSemPortao`), nunca de parâmetro. Como a
 *   consulta usa service role (a RLS não deixa o papel baixo ler a equipe), o
 *   filtro `organization_id` é manual e é a única fronteira.
 * - Sem sessão, sem empresa, ou qualquer falha: lista vazia (o cartão some).
 * - Só vínculo aceito e não revogado, papel `admin`; quem não tem `full_name`
 *   fica de fora (o nome é o único dado mostrado).
 */
export async function administradoresParaLiberar(): Promise<string[]> {
  try {
    const user = await loadAuthUser();
    if (!user) return [];
    const org = await orgAtivaSemPortao(user);
    if (!org) return [];
    return await nomesDosAdministradores(org.orgId);
  } catch {
    // Inclui o redirect do Next de sessão de suporte encerrada: a página 403
    // não pode cair por causa de um cartão opcional.
    return [];
  }
}

/** Separada para o teste exercitar a consulta com a empresa dada. */
export async function nomesDosAdministradores(organizationId: string): Promise<string[]> {
  const admin = createAdminClient();
  // Dono da plataforma não é "quem libera" da empresa (mesma regra de
  // `emailDoAdminDaEmpresa`). Sem conseguir ler quem são, não mostra ninguém.
  const donos = await admin.from("platform_admins").select("user_id").is("revoked_at", null);
  if (donos.error) return [];
  const excluidos = new Set(((donos.data ?? []) as Array<{ user_id: string }>).map((l) => l.user_id));

  const { data, error } = await admin
    .from("user_organizations")
    .select("user_id")
    .eq("organization_id", organizationId)
    .eq("role", "admin")
    .eq("provisional_until_handover", false)
    .is("revoked_at", null)
    .not("accepted_at", "is", null)
    .order("created_at", { ascending: true });
  if (error || !data) return [];

  // Corta ANTES de buscar os nomes: cada nome é uma chamada ao GoTrue.
  const ids = [...new Set(data.map((l) => l.user_id as string))]
    .filter((id) => !excluidos.has(id))
    .slice(0, MAXIMO_DE_ADMINISTRADORES);
  if (ids.length === 0) return [];

  const nomes = await nomesDosAtendentes(ids);
  const vistos: string[] = [];
  for (const id of ids) {
    const nome = nomes.get(id)?.trim();
    if (nome && !vistos.includes(nome)) vistos.push(nome);
  }
  return vistos;
}
