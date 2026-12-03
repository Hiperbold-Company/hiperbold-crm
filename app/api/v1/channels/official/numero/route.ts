/**
 * GET /api/v1/channels/official/numero: o estado do número na Meta (D-174).
 *
 * `status` (CONNECTED, PENDING...) e `code_verification_status`, lidos AO VIVO no Graph com o token
 * guardado na sessão. `precisaRegistrar` é verdadeiro no `PENDING`: o número foi verificado mas nunca
 * registrado, e a Meta não deixa enviar. Só administrador ou gerente da organização (03/11/2026). O token nunca volta.
 *
 * A Meta recusar a leitura NÃO é erro de requisição: a resposta é 200 com `disponivel: false` e o
 * motivo em português, que é a informação que a tela precisa mostrar.
 *
 * COEXISTÊNCIA (D-172): `coexistencia` diz se o número está também no app WhatsApp Business — pela marca
 * da conexão (`meta_coexistencia`) ou pela Meta (`is_on_biz_app`). `true` força `precisaRegistrar=false`:
 * registrar tiraria o número do app. A pergunta à Meta é best effort: falhar nela devolve `null` e não
 * derruba o cartão.
 *
 * Várias conexões oficiais por organização (17/11/2026): `?id=<channel_session_id>` diz qual. Id de
 * outra organização, de outro canal ou excluído = 404, sem dizer qual. Sem `id`, a oficial mais antiga
 * (a tela de hoje); a fase B (cartões) passa o id sempre.
 */
import { randomUUID } from "node:crypto";
import type { NextRequest } from "next/server";

import { fail, ok } from "@/lib/api/wrappers";
import { requireRole } from "@/lib/auth/require-role";
import { credenciaisDoCanalOficialVivo } from "@/lib/channels/meta/numero-da-sessao";
import { idDaConexaoNaQuery } from "@/lib/channels/meta/sessao-oficial-viva";
import { lerCoexistenciaDoNumero, lerEstadoDoNumero } from "@/lib/channels/meta/registro-do-numero";
import { createAdminClient } from "@/lib/supabase/admin";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const NO_STORE = { "cache-control": "no-store, max-age=0" } as const;

export async function GET(req: NextRequest): Promise<Response> {
  const requestId = randomUUID();
  const authz = await requireRole("manager", { requestId, resource: "channels_official_numero" });
  if (!authz.ok) return authz.response;

  const id = idDaConexaoNaQuery(new URL(req.url));
  if (id === null) return fail("not_found", "Conexão não encontrada.", 404, { requestId, headers: NO_STORE });

  const cred = await credenciaisDoCanalOficialVivo(createAdminClient(), authz.org.orgId, id);
  if (!cred.ok) {
    if (cred.erro === "sessao_nao_encontrada") {
      return fail("not_found", "Conexão não encontrada.", 404, { requestId, headers: NO_STORE });
    }
    return fail("invalid_request", cred.erro, 422, { requestId, headers: NO_STORE });
  }

  const estado = await lerEstadoDoNumero({ phoneNumberId: cred.phoneNumberId, token: cred.token });
  if (!estado.ok) {
    return ok({ disponivel: false as const, motivo: estado.motivo }, { requestId, headers: NO_STORE });
  }
  let coexistencia: boolean | null = cred.coexistencia ? true : null;
  if (coexistencia === null) {
    try {
      const r = await lerCoexistenciaDoNumero({ phoneNumberId: cred.phoneNumberId, token: cred.token });
      coexistencia = r.ok ? r.noApp : null;
    } catch {
      coexistencia = null;
    }
  }
  return ok(
    {
      disponivel: true as const,
      status: estado.status,
      codeVerificationStatus: estado.codeVerificationStatus,
      displayPhoneNumber: estado.displayPhoneNumber,
      verifiedName: estado.verifiedName,
      qualityRating: estado.qualityRating,
      precisaRegistrar: coexistencia === true ? false : estado.precisaRegistrar,
      coexistencia,
    },
    { requestId, headers: NO_STORE },
  );
}
