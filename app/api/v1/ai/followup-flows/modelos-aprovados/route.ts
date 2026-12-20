/**
 * GET /api/v1/ai/followup-flows/modelos-aprovados — os modelos aprovados do canal
 * que um passo de fluxo consegue enviar sozinho (viewer+, como a leitura do fluxo).
 *
 * É a lista do seletor de modelo no construtor. A de `/api/v1/channels/templates`
 * não serve: pede `admin` (quem edita fluxo é `manager`), não devolve o `id` que o
 * passo grava e inclui o que o fluxo não consegue mandar. A regra do que entra
 * mora em `lib/followup/modelos-aprovados.ts`.
 *
 * `?channel_session_id=…` restringe à conexão que envia (a ação "Avisar atendente
 * no WhatsApp"): dois números podem ter o mesmo nome de modelo com conteúdos
 * diferentes.
 */
import { randomUUID } from "node:crypto";

import type { NextRequest } from "next/server";
import { z } from "zod";

import { fail, falhaInterna, ok } from "@/lib/api/wrappers";
import { requireRole } from "@/lib/auth/require-role";
import { modelosDaConexao } from "@/lib/channels/linha-do-espelho";
import { modelosQueOFluxoEnvia, type LinhaDeModeloDoCanal } from "@/lib/followup/modelos-aprovados";
import { traduzir } from "@/lib/i18n/dicionario";
import { createClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";

const COLUNAS = "id, name, language, status, parameter_format, components";
const querySchema = z.object({ channel_session_id: z.string().uuid().optional() });

export async function GET(req: NextRequest): Promise<Response> {
  const requestId = randomUUID();
  const authz = await requireRole("viewer", { requestId, resource: "followup_flows" });
  if (!authz.ok) return authz.response;

  const parsed = querySchema.safeParse(Object.fromEntries(new URL(req.url).searchParams.entries()));
  if (!parsed.success) {
    return fail("validation_failed", traduzir("Escolha a conexão", authz.user.idioma), 422, { requestId });
  }
  const conexao = parsed.data.channel_session_id;

  const supabase = await createClient();
  if (conexao) {
    const daConexao = await modelosDaConexao<LinhaDeModeloDoCanal>(supabase, COLUNAS, {
      organizationId: authz.org.orgId,
      channelSessionId: conexao,
    });
    if (daConexao.error) return falhaInterna("internal_error", daConexao.error, { requestId });
    return ok(modelosQueOFluxoEnvia(daConexao.data), { requestId });
  }
  const { data, error } = await supabase
    .from("meta_templates")
    .select(COLUNAS)
    .eq("organization_id", authz.org.orgId)
    .order("name");
  if (error) return falhaInterna("internal_error", error, { requestId });

  return ok(modelosQueOFluxoEnvia((data ?? []) as LinhaDeModeloDoCanal[]), { requestId });
}
