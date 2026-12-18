/**
 * "Minha conexão": a pessoa RESPONSÁVEL por uma conexão vê essa conexão e a reconecta quando cai.
 *
 * O vínculo pessoa ↔ conexão NÃO é novo: é o dos "responsáveis do canal" (Configurações ›
 * Atendimento), `channel_routing_policies.channel_session_id` → `channel_routing_responsibles.user_id`,
 * o mesmo que o modo "Só a conexão própria" (`own_only`) e `fn_numero_da_transferencia` leem.
 * Quem escreve o vínculo é só a RPC de Atendimento (admin); aqui só se LÊ.
 *
 * Decisão do dono do produto (18/12/2026): na empresa com uma atendente por número, cada uma tem
 * de conseguir religar o PRÓPRIO WhatsApp sem depender do administrador. Nada além disso: não cria,
 * não exclui, não renomeia, não configura e não vê as conexões dos outros.
 *
 * As leituras usam o cliente da SESSÃO (a RLS de leitura das duas tabelas é "membro da
 * organização") e filtram `organization_id` explicitamente — a organização vem da sessão
 * autenticada, nunca do path nem do corpo. Erro de banco = NÃO é responsável (falha fechada).
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import { requireRole, type RoleCheck } from "@/lib/auth/require-role";
import type { Role } from "@/lib/auth/types";
import { ARCHIVED_AT, queryTolerantToMissingArchived } from "@/lib/channels/archived";
import { cartaoDaLinha, type CartaoDaConexao } from "@/lib/channels/conexoes-em-cartoes";
import { logger } from "@/lib/logger";
import { createClient } from "@/lib/supabase/server";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * O piso de papel de quem reconecta pela responsabilidade. `viewer` é leitor: mesmo se aparecer
 * como responsável, não religa número da empresa.
 */
export const PAPEL_MINIMO_DO_RESPONSAVEL: Role = "agent";

/** Sem credencial nenhuma: só o que o cartão mostra (nome, número, status, forma de reconectar). */
const COLUNAS_DO_CARTAO =
  "id, provider, display_name, phone_number, status, created_at, meta_waba_id, meta_phone_number_id";

/** `userId` é responsável pela conexão `channelSessionId` NESTA organização? */
export async function ehResponsavelDaConexao(
  db: SupabaseClient,
  alvo: { organizationId: string; channelSessionId: string; userId: string },
): Promise<boolean> {
  if (!UUID.test(alvo.channelSessionId)) return false;
  try {
    const { data: politica, error } = await db
      .from("channel_routing_policies")
      .select("id")
      .eq("organization_id", alvo.organizationId)
      .eq("channel_session_id", alvo.channelSessionId)
      .maybeSingle();
    if (error || !politica) return false;
    const { data: linhas, error: erroDoVinculo } = await db
      .from("channel_routing_responsibles")
      .select("user_id")
      .eq("organization_id", alvo.organizationId)
      .eq("policy_id", (politica as { id: string }).id)
      .eq("user_id", alvo.userId)
      .limit(1);
    if (erroDoVinculo) return false;
    return Array.isArray(linhas) && linhas.length > 0;
  } catch (err) {
    logger.warn("[minha-conexao] leitura do responsável falhou; tratado como não responsável", {
      organization_id: alvo.organizationId,
      erro: err instanceof Error ? err.name : "desconhecido",
    });
    return false;
  }
}

/** As conexões (vivas, não arquivadas) de que `userId` é responsável nesta organização. */
export async function conexoesDoResponsavel(
  db: SupabaseClient,
  alvo: { organizationId: string; userId: string },
): Promise<{ data: CartaoDaConexao[]; error: boolean }> {
  const { data: vinculos, error } = await db
    .from("channel_routing_responsibles")
    .select("policy_id")
    .eq("organization_id", alvo.organizationId)
    .eq("user_id", alvo.userId);
  if (error) return { data: [], error: true };
  const politicas = ((vinculos ?? []) as Array<{ policy_id: string }>).map((v) => v.policy_id);
  if (politicas.length === 0) return { data: [], error: false };

  const { data: canais, error: erroDosCanais } = await db
    .from("channel_routing_policies")
    .select("channel_session_id")
    .eq("organization_id", alvo.organizationId)
    .in("id", politicas);
  if (erroDosCanais) return { data: [], error: true };
  const ids = ((canais ?? []) as Array<{ channel_session_id: string }>).map((c) => c.channel_session_id);
  if (ids.length === 0) return { data: [], error: false };

  const r = await queryTolerantToMissingArchived(
    () =>
      db
        .from("channel_sessions")
        .select(COLUNAS_DO_CARTAO)
        .eq("organization_id", alvo.organizationId)
        .in("id", ids)
        .is(ARCHIVED_AT, null)
        .order("created_at", { ascending: true }),
    () =>
      db
        .from("channel_sessions")
        .select(COLUNAS_DO_CARTAO)
        .eq("organization_id", alvo.organizationId)
        .in("id", ids)
        .order("created_at", { ascending: true }),
  );
  if (r.error) return { data: [], error: true };
  const linhas = (r.data ?? []) as unknown as Record<string, unknown>[];
  return { data: linhas.map(cartaoDaLinha), error: false };
}

/** A pessoa é responsável por ALGUMA conexão viva? (a porta "Minha conexão" no menu). Nunca lança. */
export async function temConexaoPropria(
  db: SupabaseClient,
  alvo: { organizationId: string; userId: string },
): Promise<boolean> {
  try {
    const r = await conexoesDoResponsavel(db, alvo);
    return !r.error && r.data.length > 0;
  } catch {
    return false;
  }
}

export type AcessoAConexao =
  | (Extract<RoleCheck, { ok: true }> & { via: "papel" | "responsavel" })
  | Extract<RoleCheck, { ok: false }>;

/**
 * A guarda das rotas de RECONEXÃO: passa quem tem o papel da rota (`min`, o piso de sempre) OU
 * quem é responsável por ESTA conexão nesta organização (com papel ≥ `agent`).
 *
 * A ordem importa:
 *  1. `requireRole("agent")` primeiro — MFA, org suspensa, org da aba e acompanhamento valem
 *     para os dois caminhos, e leitor (`viewer`) para aqui.
 *  2. O vínculo no banco. Responsável passa com `via: "responsavel"`.
 *  3. Senão, `requireRole(min)` com as MESMAS opções: o portão de antes, intacto (inclusive o
 *     atalho do admin de plataforma e o `authz.denied` de quem não passa).
 *
 * Chamar o piso da rota primeiro gravaria um `authz.denied` a cada reconexão legítima da
 * atendente (o polling do QR é de 3 s); decidir pelo `org.role` do cookie quebraria o admin de
 * plataforma, cujo papel na organização pode ser `viewer`.
 */
export async function requirePapelOuResponsavelDaConexao(
  min: Role,
  channelSessionId: string,
  opts: Parameters<typeof requireRole>[1] = {},
): Promise<AcessoAConexao> {
  const membro = await requireRole(PAPEL_MINIMO_DO_RESPONSAVEL, opts);
  if (!membro.ok) return membro;

  let responsavel = false;
  try {
    responsavel = await ehResponsavelDaConexao(await createClient(), {
      organizationId: membro.org.orgId,
      channelSessionId,
      userId: membro.user.id,
    });
  } catch {
    responsavel = false;
  }
  if (responsavel) return { ...membro, via: "responsavel" };

  const papel = await requireRole(min, opts);
  return papel.ok ? { ...papel, via: "papel" } : papel;
}
