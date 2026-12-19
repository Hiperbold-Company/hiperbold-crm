import { randomUUID } from "node:crypto";
import { z } from "zod";
import { requireSupportWrite } from "@/lib/impersonate/support";
import {
  FRASE_NUMERO_DIFERENTE,
  numeroDiferenteDoGravado,
  requirePapelOuDonaDaConexao,
  STATUS_CONECTADO,
} from "@/lib/channels/dona-da-conexao";
import { dentroDoLimiteDoPareamentoQr } from "@/lib/channels/pareamento-qr-limite";
import { mfaEmDivida } from "@/lib/auth/server";
import { createClient } from "@/lib/supabase/server";
import { ok, fail } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import {
  PairingCodeError,
  pairingPhoneSchema,
  requestChannelPairingCode,
} from "@/lib/channels/pairing-code";
import { traduzir } from "@/lib/i18n/dicionario";

export const dynamic = "force-dynamic";
const input = z.object({ phone_number: pairingPhoneSchema }).strict();

export async function POST(
  req: Request,
  { params }: { params: Promise<{ id: string }> },
): Promise<Response> {
  const requestId = randomUUID();
  const headers = { "Cache-Control": "no-store, max-age=0" };
  const supportDenied = await requireSupportWrite();
  if (supportDenied) return supportDenied;
  // Admin, ou a DONA desta conexão ("Minha conexão"), conferida no banco.
  const authz = await requirePapelOuDonaDaConexao("admin", (await params).id, {
    requestId,
    resource: "channel_sessions",
    allowPlatformAdmin: true,
  });
  if (!authz.ok) return authz.response;
  if (await mfaEmDivida())
    return fail("mfa_required", "Confirme a verificação em duas etapas.", 403, {
      requestId,
      headers,
    });
  const t = (text: string) => traduzir(text, authz.user.idioma);
  const path = z.object({ id: z.string().uuid() }).safeParse(await params);
  const body = input.safeParse(await req.json().catch(() => null));
  if (!path.success || !body.success)
    return fail(
      "validation_error",
      t("Informe o telefone completo com código do país e DDD."),
      400,
      { requestId, headers },
    );
  if (authz.via === "dona") {
    // A dona só reconecta número CAÍDO, e a cota de códigos dela é por CONEXÃO.
    if (authz.conexao.status === STATUS_CONECTADO)
      return fail(
        "connection_working",
        t("Este número já está conectado. A reconexão só vale para número desconectado."),
        409,
        { requestId, headers },
      );
    // O código pareia o aparelho do número digitado: a dona não troca o número da conexão.
    if (numeroDiferenteDoGravado(authz.conexao.phone_number, body.data.phone_number))
      return fail("connection_number_mismatch", t(FRASE_NUMERO_DIFERENTE), 409, { requestId, headers });
    if (!(await dentroDoLimiteDoPareamentoQr("reconectar_codigo", `${authz.org.orgId}:${path.data.id}`)))
      return fail(
        "rate_limited",
        t("Já foram pedidos códigos demais. Leia o QR Code ou tente mais tarde."),
        429,
        { requestId, headers: { ...headers, "Retry-After": "3600" } },
      );
  }
  try {
    const result = await requestChannelPairingCode(
      await createClient(),
      authz.org.orgId,
      path.data.id,
      body.data.phone_number,
    );
    void audit({
      action: "channel.pairing_code_requested",
      actorUserId: authz.user.id,
      organizationId: authz.org.orgId,
      resourceType: "channel_session",
      resourceId: path.data.id,
      requestId,
      metadata: { acesso: authz.via },
    });
    return ok(result, { requestId, headers });
  } catch (error) {
    if (error instanceof PairingCodeError)
      return fail(error.code, t(error.message), error.status, {
        requestId,
        headers: { ...headers, ...(error.status === 429 ? { "Retry-After": "30" } : {}) },
      });
    return fail(
      "pairing_unavailable",
      t("Não foi possível gerar o código. Tente novamente."),
      502,
      { requestId, headers },
    );
  }
}
