/**
 * GET /api/v1/scheduled-messages/[id]/envios — o histórico de uma mensagem
 * agendada que se repete (migration 1056): uma linha por ocorrência, com o
 * desfecho (enviada, falhou, cancelada) e o motivo, da mais recente para a mais
 * antiga.
 *
 * Leitura pelo cliente da SESSÃO: a RLS de `scheduled_message_envios` é a mesma
 * da conversa (quem não enxerga a conversa não vê o histórico dela). A
 * organização vem da sessão e também filtra a consulta.
 */
import { randomUUID } from "node:crypto";
import { type NextRequest } from "next/server";
import { z } from "zod";

import { fail, falhaInterna, ok } from "@/lib/api/wrappers";
import { requireRole } from "@/lib/auth/require-role";
import { traduzir } from "@/lib/i18n/dicionario";
import { createClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";

interface RouteParams {
  params: Promise<{ id: string }>;
}

/** O histórico mostra as últimas ocorrências; a série inteira fica no banco. */
const LIMITE = 100;

export interface OcorrenciaDaSerie {
  id: string;
  prevista_para: string;
  status: "enviada" | "falhou" | "cancelada";
  motivo: string | null;
  message_id: string | null;
  created_at: string;
}

export async function GET(_req: NextRequest, { params }: RouteParams): Promise<Response> {
  const requestId = randomUUID();
  const authz = await requireRole("viewer", { requestId, resource: "scheduled_messages" });
  if (!authz.ok) return authz.response;
  const t = (texto: string) => traduzir(texto, authz.user.idioma);
  const { id } = await params;
  if (!z.string().uuid().safeParse(id).success) {
    return fail("not_found", t("Mensagem agendada não encontrada."), 404, { requestId });
  }

  const sessao = await createClient();
  const { data, error } = await sessao
    .from("scheduled_message_envios")
    .select("id, prevista_para, status, motivo, message_id, created_at")
    .eq("organization_id", authz.org.orgId)
    .eq("scheduled_message_id", id)
    .order("prevista_para", { ascending: false })
    .limit(LIMITE);
  if (error) return falhaInterna("internal_error", error, { requestId });
  return ok((data ?? []) as OcorrenciaDaSerie[], { requestId });
}
