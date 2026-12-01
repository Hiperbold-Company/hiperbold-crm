import "server-only";

import { headers } from "next/headers";

import { urlDo403 } from "@/lib/auth/url-do-403";

/**
 * Destino do redirecionamento para /403, já com a tela bloqueada (`?de=`).
 * O caminho vem do `x-pathname` que o `proxy.ts` grava antes de cada página.
 * Uso: `redirect(await urlSemAcesso())`. Nunca lança: sem cabeçalho, cai em `/403`.
 */
export async function urlSemAcesso(): Promise<string> {
  try {
    return urlDo403((await headers()).get("x-pathname"));
  } catch {
    return "/403";
  }
}
