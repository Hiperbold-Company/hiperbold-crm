/**
 * GET   /api/v1/channel-sessions/[id]/dona — a dona do número e quem pode sê-lo (membros ativos).
 * PATCH /api/v1/channel-sessions/[id]/dona — `{ owner_user_id: uuid | null }`: escolhe ou tira a dona.
 *
 * A DONA é quem reconecta este número quando ele cai, em "Minha conexão" (`owner_user_id`, migration
 * 1264). Não é a lista de distribuição (Configurações › Atendimento). Só ADMIN escolhe: a rota exige
 * admin e a gravação passa pela RPC `fn_definir_dono_da_conexao`, que confere de novo no banco
 * (admin + MFA provada + suporte com escrita) e recusa quem não é membro ativo. organization_id vem
 * da sessão — nunca do path nem do corpo.
 */
import { randomUUID } from "node:crypto";
import type { NextRequest } from "next/server";
import { z } from "zod";

import { fail, ok } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import { requireRole } from "@/lib/auth/require-role";
import { mfaEmDivida } from "@/lib/auth/server";
import { requireSupportWrite } from "@/lib/impersonate/support";
import { traduzir } from "@/lib/i18n/dicionario";
import { loadChannelRoutingSettings } from "@/lib/routing/channel-policies";
import { createClient } from "@/lib/supabase/server";
import { PESSOA_NAO_RECEBE, recusouPorNaoReceber } from "@/lib/team/recebe-atendimento";

export const dynamic = "force-dynamic";
type Context = { params: Promise<{ id: string }> };

const corpoSchema = z.object({ owner_user_id: z.uuid().nullable() }).strict();

export async function GET(_req: NextRequest, { params }: Context): Promise<Response> {
  const requestId = randomUUID();
  const auth = await requireRole("admin", { requestId, resource: "channel_sessions", allowPlatformAdmin: "leitura" });
  if (!auth.ok) return auth.response;
  const t = (texto: string) => traduzir(texto, auth.user.idioma);
  const { id } = await params;
  if (!z.uuid().safeParse(id).success) return fail("validation_failed", t("Canal inválido."), 422, { requestId });

  const db = await createClient();
  const { data, error } = await db
    .from("channel_sessions")
    .select("id, owner_user_id")
    .eq("organization_id", auth.org.orgId)
    .eq("id", id)
    .is("archived_at", null)
    .maybeSingle();
  if (error) return fail("internal_error", t("Não foi possível ler a dona do número."), 500, { requestId });
  if (!data) return fail("not_found", t("Canal não encontrado."), 404, { requestId });
  try {
    // Os mesmos membros ativos (agent, manager, admin) que a tela de Atendimento lista.
    const { members } = await loadChannelRoutingSettings(db, auth.org.orgId);
    return ok({ owner_user_id: (data as { owner_user_id: string | null }).owner_user_id ?? null, members }, { requestId });
  } catch {
    return fail("internal_error", t("Não foi possível ler a dona do número."), 500, { requestId });
  }
}

export async function PATCH(req: NextRequest, { params }: Context): Promise<Response> {
  const supportDenied = await requireSupportWrite();
  if (supportDenied) return supportDenied;

  const requestId = randomUUID();
  const auth = await requireRole("admin", { requestId, resource: "channel_sessions", allowPlatformAdmin: true });
  if (!auth.ok) return auth.response;
  const t = (texto: string) => traduzir(texto, auth.user.idioma);
  if (await mfaEmDivida()) return fail("mfa_required", t("Confirme a verificação em duas etapas."), 403, { requestId });

  const { id } = await params;
  if (!z.uuid().safeParse(id).success) return fail("validation_failed", t("Canal inválido."), 422, { requestId });
  const corpo = corpoSchema.safeParse(await req.json().catch(() => null));
  if (!corpo.success) return fail("validation_failed", t("Escolha uma pessoa da equipe."), 422, { requestId });

  const { data, error } = await (await createClient()).rpc("fn_definir_dono_da_conexao", {
    p_org: auth.org.orgId,
    p_channel: id,
    p_user: corpo.data.owner_user_id,
  });
  if (error) {
    if (error.code === "P0002") return fail("not_found", t("Canal não encontrado."), 404, { requestId });
    if (recusouPorNaoReceber(error)) return fail("validation_failed", t(PESSOA_NAO_RECEBE), 422, { requestId });
    if (error.code === "22023")
      return fail("validation_failed", t("A equipe mudou. Atualize a página e escolha de novo."), 422, { requestId });
    if (error.code === "42501")
      return fail("forbidden", t("Só o administrador escolhe a dona do número."), 403, { requestId });
    return fail("internal_error", t("Não foi possível salvar. Tente novamente."), 500, { requestId });
  }
  const r = (data ?? {}) as { anterior?: string | null };

  void audit({
    action: "channel.owner_changed",
    actorUserId: auth.user.id,
    organizationId: auth.org.orgId,
    resourceType: "channel_session",
    resourceId: id,
    requestId,
    metadata: { anterior: r.anterior ?? null, nova: corpo.data.owner_user_id },
  });

  return ok({ id, owner_user_id: corpo.data.owner_user_id }, { requestId });
}
