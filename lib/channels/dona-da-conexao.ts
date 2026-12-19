/**
 * "Minha conexão": a DONA de um número o vê e o reconecta quando ele CAI.
 *
 * O vínculo é `channel_sessions.owner_user_id` (migration 1264), uma pessoa só, que só admin grava
 * (`fn_definir_dono_da_conexao`: admin + MFA + suporte). NÃO é a lista de distribuição
 * (`channel_routing_responsibles`, "responsáveis do canal"): aquela pode ter várias pessoas e gerente
 * a edita, e dar a ela o poder de reparear deixaria uma atendente deslogar um número que funciona e
 * pareá-lo no próprio celular. A dona revogada ou rebaixada a leitora perde o vínculo no banco.
 *
 * O que a dona pode, e só isso: reconectar o PRÓPRIO número quando ele está caído — inclusive com
 * `force` (descartar a credencial revogada e gerar QR novo), porque o número já não funciona. Não mexe
 * em número conectado (o banco e o estado ao vivo são conferidos antes de qualquer stop/logout), não
 * troca o número da conexão por outro, não cria, não exclui, não renomeia, não configura e não vê os
 * números dos outros. Essas recusas moram nas rotas, que recebem
 * `via: "dona"` desta guarda.
 *
 * As leituras usam o cliente da SESSÃO (a RLS de leitura de `channel_sessions` é "membro da
 * organização") e filtram `organization_id` pela organização da sessão autenticada, nunca do path nem
 * do corpo. Erro de banco = não é dona (falha fechada).
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import { requireRole, type RoleCheck } from "@/lib/auth/require-role";
import { roleAtLeast, type Role } from "@/lib/auth/types";
import { ARCHIVED_AT, queryTolerantToMissingArchived } from "@/lib/channels/archived";
import { cartaoDaLinha, type CartaoDaConexao } from "@/lib/channels/conexoes-em-cartoes";
import { logger } from "@/lib/logger";
import { createClient } from "@/lib/supabase/server";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** O piso de papel da dona. `viewer` é leitor e não religa número (o banco também tira o vínculo). */
export const PAPEL_MINIMO_DA_DONA: Role = "agent";

/** O status que o banco grava para número conectado. A dona não mexe nele. */
export const STATUS_CONECTADO = "WORKING";

/** Sem credencial nenhuma: só o que o cartão mostra (nome, número, status, forma de reconectar). */
const COLUNAS_DO_CARTAO =
  "id, provider, display_name, phone_number, status, created_at, meta_waba_id, meta_phone_number_id";

export interface ConexaoDaDona {
  status: string | null;
  /** O número gravado: a dona não conclui a reconexão com OUTRO número (só admin/gerente trocam). */
  phone_number: string | null;
}

/** A conexão `channelSessionId`, NESTA organização, se `userId` for a dona; senão `null`. */
export async function conexaoDaDona(
  db: SupabaseClient,
  alvo: { organizationId: string; channelSessionId: string; userId: string },
): Promise<ConexaoDaDona | null> {
  if (!UUID.test(alvo.channelSessionId)) return null;
  try {
    const { data, error } = await db
      .from("channel_sessions")
      .select("id, status, phone_number")
      .eq("organization_id", alvo.organizationId)
      .eq("id", alvo.channelSessionId)
      .eq("owner_user_id", alvo.userId)
      // Conexão excluída da Central não é "dela" para reconectar: arquivada não volta por aqui.
      .is("archived_at", null)
      .maybeSingle();
    if (error || !data) return null;
    const linha = data as { status?: string | null; phone_number?: string | null };
    return { status: linha.status ?? null, phone_number: linha.phone_number ?? null };
  } catch (err) {
    logger.warn("[minha-conexao] leitura da dona falhou; tratado como não dona", {
      organization_id: alvo.organizationId,
      erro: err instanceof Error ? err.name : "desconhecido",
    });
    return null;
  }
}

/** `userId` é a dona da conexão nesta organização? */
export async function ehDonaDaConexao(
  db: SupabaseClient,
  alvo: { organizationId: string; channelSessionId: string; userId: string },
): Promise<boolean> {
  return (await conexaoDaDona(db, alvo)) !== null;
}

/**
 * Quem chama é a dona e NÃO é admin (admin grava pelo próprio papel)? Decide, nas rotas que gravam o
 * estado do número, se a escrita vai pelo cliente de serviço (a RLS de escrita é de admin).
 */
export async function donaSemPapelDeAdmin(
  db: SupabaseClient,
  alvo: { organizationId: string; channelSessionId: string; userId: string; role: string | null | undefined },
): Promise<boolean> {
  if (!roleAtLeast(alvo.role, PAPEL_MINIMO_DA_DONA) || roleAtLeast(alvo.role, "admin")) return false;
  return ehDonaDaConexao(db, alvo);
}

/** As conexões (vivas, não arquivadas) de que `userId` é dona nesta organização. */
export async function conexoesDaDona(
  db: SupabaseClient,
  alvo: { organizationId: string; userId: string },
): Promise<{ data: CartaoDaConexao[]; error: boolean }> {
  const r = await queryTolerantToMissingArchived(
    () =>
      db
        .from("channel_sessions")
        .select(COLUNAS_DO_CARTAO)
        .eq("organization_id", alvo.organizationId)
        .eq("owner_user_id", alvo.userId)
        .is(ARCHIVED_AT, null)
        .order("created_at", { ascending: true }),
    () =>
      db
        .from("channel_sessions")
        .select(COLUNAS_DO_CARTAO)
        .eq("organization_id", alvo.organizationId)
        .eq("owner_user_id", alvo.userId)
        .order("created_at", { ascending: true }),
  );
  if (r.error) return { data: [], error: true };
  const linhas = (r.data ?? []) as unknown as Record<string, unknown>[];
  return { data: linhas.map(cartaoDaLinha), error: false };
}

/** A pessoa é dona de ALGUMA conexão viva? (a porta "Minha conexão" no menu). Nunca lança. */
export async function temConexaoPropria(
  db: SupabaseClient,
  alvo: { organizationId: string; userId: string },
): Promise<boolean> {
  try {
    const r = await conexoesDaDona(db, alvo);
    return !r.error && r.data.length > 0;
  } catch {
    return false;
  }
}

export type AcessoAConexao =
  | (Extract<RoleCheck, { ok: true }> & { via: "papel" } )
  | (Extract<RoleCheck, { ok: true }> & { via: "dona"; conexao: ConexaoDaDona })
  | Extract<RoleCheck, { ok: false }>;

/**
 * A guarda das rotas de RECONEXÃO: passa quem tem o papel da rota (`min`, o piso de sempre) OU a
 * dona DESTA conexão nesta organização (com papel ≥ `agent`).
 *
 * A ordem importa:
 *  1. `requireRole("agent")` primeiro — MFA, org suspensa, org da aba e acompanhamento valem para os
 *     dois caminhos, e leitor (`viewer`) para aqui.
 *  2. Quem tem o papel da rota (pelo snapshot do cookie, ou admin de plataforma) segue pelo portão de
 *     sempre, `requireRole(min)` com as MESMAS opções: admin não vira "dona" e não perde poder.
 *  3. Senão, o vínculo no banco. Dona passa com `via: "dona"` e o status do número, para a rota
 *     recusar o que a dona não pode (número conectado, `force`).
 *  4. Senão, `requireRole(min)`: o 403 de sempre, com o `authz.denied` de quem não passa.
 *
 * Chamar o piso da rota antes do vínculo gravaria um `authz.denied` a cada reconexão legítima da
 * atendente (o polling do QR é de 3 s).
 */
export async function requirePapelOuDonaDaConexao(
  min: Role,
  channelSessionId: string,
  opts: Parameters<typeof requireRole>[1] = {},
): Promise<AcessoAConexao> {
  const membro = await requireRole(PAPEL_MINIMO_DA_DONA, opts);
  if (!membro.ok) return membro;

  const temOPapel =
    roleAtLeast(membro.org.role, min) || (membro.user.is_platform_admin && !membro.user.support);
  if (!temOPapel) {
    let conexao: ConexaoDaDona | null = null;
    try {
      conexao = await conexaoDaDona(await createClient(), {
        organizationId: membro.org.orgId,
        channelSessionId,
        userId: membro.user.id,
      });
    } catch {
      conexao = null;
    }
    if (conexao) return { ...membro, via: "dona", conexao };
  }

  const papel = await requireRole(min, opts);
  return papel.ok ? { ...papel, via: "papel" } : papel;
}

/** Só os dígitos: "+55 (11) 91111-0000" e "5511911110000" são o mesmo número. */
export function digitosDoNumero(numero: string | null | undefined): string {
  return (numero ?? "").replace(/\D/g, "");
}

/**
 * A dona tenta concluir com OUTRO aparelho? Verdadeiro só quando há número gravado E o novo é
 * diferente. Sem número gravado (conexão que nunca pareou) não há o que proteger.
 */
export function numeroDiferenteDoGravado(gravado: string | null | undefined, novo: string | null | undefined): boolean {
  const a = digitosDoNumero(gravado);
  const b = digitosDoNumero(novo);
  return a.length > 0 && b.length > 0 && a !== b;
}

export const FRASE_NUMERO_DIFERENTE =
  "Este é outro número de WhatsApp. A conexão só pode voltar com o mesmo número; para trocar o número, fale com o administrador.";
