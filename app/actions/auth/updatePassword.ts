"use server";

import { headers } from "next/headers";
import { redirect } from "next/navigation";

import { ipDoCliente } from "@/lib/http/ip-do-cliente";
import { createClient } from "@/lib/supabase/server";
import { resetPasswordSchema, type ResetPasswordInput } from "@/lib/auth/schemas";
import { validarSenhaComContexto } from "@/lib/auth/senha-contextual";
import { loadAuthUser } from "@/lib/auth/server";
import { normalizarIdioma, parseAcceptLanguage } from "@/lib/i18n/idiomas";
import { audit } from "@/lib/audit";
import { mfaBloqueadoPorFalhas, registrarFalhaDeMfa } from "@/lib/auth/rate-limit";
import { invalidarUsuario } from "@/lib/auth/cache-curto";

export type UpdatePasswordResult = {
  ok: false;
  error:
    | "validation_error"
    | "session_expired"
    | "same_password"
    | "update_failed"
    | "mfa_required"
    | "mfa_invalid"
    | "mfa_locked";
  details?: Record<string, unknown>;
};

/**
 * Define a nova senha dentro da sessão de recovery (estabelecida pelo link do
 * e-mail via /auth/confirm). Ao concluir, encerra TODAS as sessões da conta e redireciona para
 * /login?reset=success — o usuário prova a senha nova num login limpo.
 */
export async function updatePassword(
  input: ResetPasswordInput,
): Promise<UpdatePasswordResult> {
  const parsed = resetPasswordSchema.safeParse(input);
  if (!parsed.success) {
    return {
      ok: false,
      error: "validation_error",
      details: parsed.error.flatten().fieldErrors,
    };
  }

  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return { ok: false, error: "session_expired" };

  const hdrs = await headers();
  const requestId = hdrs.get("x-request-id");
  // D-036: o primeiro salto do `x-forwarded-for` é forjável pelo cliente;
  // `ipDoCliente` lê o salto confiável (ver `lib/http/ip-do-cliente.ts`).
  const ip = ipDoCliente(hdrs);
  const userAgent = hdrs.get("user-agent") ?? null;

  // Antes do segundo fator, para a recusa não gastar o código. Perfil ilegível não trava a troca:
  // vale a marca da instalação e o e-mail da sessão.
  const perfil = await loadAuthUser().catch(() => null);
  const recusaDaSenha = await validarSenhaComContexto({
    senha: parsed.data.password,
    email: user.email ?? null,
    organizationId: perfil?.organizations[0]?.organization_id ?? null,
    idioma: normalizarIdioma(perfil?.idioma ?? parseAcceptLanguage(hdrs.get("accept-language"))),
  });
  if (recusaDaSenha) {
    return { ok: false, error: "validation_error", details: { password: [recusaDaSenha] } };
  }

  // Conta com MFA: a sessão de recovery entra em AAL1, mas o GoTrue recusa a
  // troca de senha em AAL1 quando há fator verificado ("AAL2 session is
  // required..."). Elevamos para AAL2 com um challenge TOTP antes do update.
  const { data: aal } = await supabase.auth.mfa.getAuthenticatorAssuranceLevel();
  if (aal?.currentLevel === "aal1" && aal?.nextLevel === "aal2") {
    if (!parsed.data.mfa_code) return { ok: false, error: "mfa_required" };
    // Mesmo balde por usuário do verifyMfa: o código conferido aqui é o mesmo.
    if (await mfaBloqueadoPorFalhas(user.id)) return { ok: false, error: "mfa_locked" };
    const { data: factors } = await supabase.auth.mfa.listFactors();
    const totp = factors?.totp?.[0];
    if (!totp) return { ok: false, error: "update_failed" };
    const { data: challenge, error: chErr } = await supabase.auth.mfa.challenge({
      factorId: totp.id,
    });
    if (chErr || !challenge) return { ok: false, error: "mfa_invalid" };
    const { error: verifyErr } = await supabase.auth.mfa.verify({
      factorId: totp.id,
      challengeId: challenge.id,
      code: parsed.data.mfa_code,
    });
    if (verifyErr) {
      await registrarFalhaDeMfa(user.id);
      return { ok: false, error: "mfa_invalid" };
    }
  }

  const { error } = await supabase.auth.updateUser({ password: parsed.data.password });

  if (error) {
    if (/different from the old password/i.test(error.message)) {
      return { ok: false, error: "same_password" };
    }
    await audit({
      action: "auth.password_reset_failed",
      actorUserId: user.id,
      metadata: { reason: error.message },
      requestId,
      ip,
      userAgent,
    });
    return { ok: false, error: "update_failed" };
  }

  // Senha trocada: o cache curto da sessão (proxy e servidor) não pode seguir
  // servindo "autenticado" por até 30 s a uma sessão que o signOut abaixo derruba.
  invalidarUsuario(user.id);

  await audit({
    action: "auth.password_reset_completed",
    actorUserId: user.id,
    metadata: {},
    requestId,
    ip,
    userAgent,
  });

  // Senha trocada: toda sessão que já existia na conta (a de quem a tinha antes, inclusive) cai. É o ponto de
  // um sequestro de conta ser desfeito pela recuperação. As OUTRAS primeiro e conferido, depois a desta sessão
  // (a recuperação não deve ficar de pé). Falha ao derrubar não desfaz a senha nova, mas deixa rastro.
  const outras = await supabase.auth.signOut({ scope: "others" });
  if (outras.error) {
    await audit({
      action: "auth.password_reset_failed",
      actorUserId: user.id,
      metadata: { reason: "sessoes_nao_encerradas" },
      requestId,
      ip,
      userAgent,
    });
  }
  await supabase.auth.signOut();
  redirect("/login?reset=success");
}
