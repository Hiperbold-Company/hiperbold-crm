"use server";

/**
 * Server Action: start the Nuvemshop OAuth flow for the active org.
 *
 * Resolves auth + active org, validates env config, mints an HMAC-signed state
 * token, then redirects to Nuvemshop's authorize URL. If credentials aren't
 * configured (dev / fresh deploy), returns `{ ok: false, error: "not_configured" }`
 * so the UI can render the "configure env" card without crashing.
 */

import { supportWriteError, authenticatedSessionId } from "@/lib/impersonate/support";
import { randomBytes } from "node:crypto";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { assinarVinculo, NOME_DO_VINCULO, VALIDADE_DO_VINCULO_S } from "@/lib/agenda/google/vinculo";
import { loadAuthUser, mfaEmDivida, resolveActiveOrg } from "@/lib/auth/server";
import { podeAdministrarEmpresa } from "@/lib/auth/pode-administrar-empresa";
import { buildAuthorizeUrl } from "@/lib/nuvemshop/oauth";
import { env } from "@/lib/env";
import { getConfig } from "@/lib/nuvemshop/config";
import { CAMINHO_DO_CALLBACK, issueState } from "@/lib/nuvemshop/state";
import { cookieSecure } from "@/lib/supabase/cookie-secure";

export type ConnectResult =
  | { ok: false; error: "auth_required" | "no_active_org" | "forbidden" | "mfa_required" | "not_configured" };

export async function connectNuvemshop(): Promise<ConnectResult> {
  const user = await loadAuthUser();
  if (!user) return { ok: false, error: "auth_required" };

  if (supportWriteError(user.support)) return { ok: false, error: "forbidden" };
  const activeOrg = await resolveActiveOrg(user);
  if (!activeOrg) return { ok: false, error: "no_active_org" };

  // Only `admin` can wire up integrations (RBAC). `manager`/`agent`/`viewer`
  // see the UI read-only.
  if (!podeAdministrarEmpresa(user, activeOrg)) {
    return { ok: false, error: "forbidden" };
  }
  // A mesma régua de `updateMarcaDaOrganizacao`: depois do papel, a prova do
  // segundo fator de quem o tem (e o código, para quem age pelo poder de
  // plataforma — `mfaEmDivida`).
  if (await mfaEmDivida()) return { ok: false, error: "mfa_required" };

  const cfg = getConfig();
  if (!cfg) return { ok: false, error: "not_configured" };

  const nonce = randomBytes(16).toString("hex");
  const state = issueState(activeOrg.orgId, { userId: user.id, authSessionId: await authenticatedSessionId() }, nonce);
  // O par do `state`, conferido na volta: o cookie da sessão é `strict` e não viaja da
  // Nuvemshop para cá (ver `lib/agenda/google/vinculo.ts`), este é `lax`.
  (await cookies()).set(NOME_DO_VINCULO, assinarVinculo(nonce, env.INTERNAL_SECRET), {
    httpOnly: true,
    sameSite: "lax",
    secure: cookieSecure(),
    path: CAMINHO_DO_CALLBACK,
    maxAge: VALIDADE_DO_VINCULO_S,
  });
  const url = buildAuthorizeUrl({ appId: cfg.appId, state });
  redirect(url);
}
