/**
 * GET /api/v1/profile/avatar/{id}: serve a foto do perfil.
 *
 * O bucket é privado, então o binário sai daqui, com sessão. Só o DONO lê: hoje a foto aparece
 * apenas no menu e no Perfil da própria pessoa, e abrir para outros usuários da instalação
 * atravessaria empresas sem ninguém precisar. Tela que mostrar a foto de um colega terá de
 * conferir a organização aqui.
 *
 * Cache só do navegador: a foto nova tem URL nova, então ele não atrasa troca nenhuma.
 */
import { randomUUID } from "node:crypto";
import type { NextRequest } from "next/server";

import { fail } from "@/lib/api/wrappers";
import { loadAuthUser } from "@/lib/auth/server";
import { logger } from "@/lib/logger";
import {
  BUCKET_DO_AVATAR_DO_PERFIL,
  caminhoDoAvatar,
  farejarTipoDeAvatar,
  lerIdPublicoDoAvatar,
} from "@/lib/profile/avatar";
import { createAdminClient } from "@/lib/supabase/admin";

export const dynamic = "force-dynamic";

export async function GET(_req: NextRequest, ctx: { params: Promise<{ id: string }> }): Promise<Response> {
  const requestId = randomUUID();
  const naoAchei = () => fail("not_found", "Foto não encontrada.", 404, { requestId });

  const alvo = lerIdPublicoDoAvatar((await ctx.params).id);
  if (!alvo) return naoAchei();
  const user = await loadAuthUser();
  if (!user) return fail("unauthenticated", "Faça login para ver a foto.", 401, { requestId });
  if (alvo.userId !== user.id) return naoAchei();

  const { data, error } = await createAdminClient()
    .storage.from(BUCKET_DO_AVATAR_DO_PERFIL)
    .download(caminhoDoAvatar(alvo.userId, alvo.arquivoId));
  if (error || !data) {
    if (error && !/not found/i.test(error.message)) {
      logger.warn("[profile/avatar] leitura falhou", { requestId, detalhe: error.message });
    }
    return naoAchei();
  }

  const bytes = new Uint8Array(await data.arrayBuffer());
  const tipo = farejarTipoDeAvatar(bytes);
  if (!tipo) return naoAchei();
  return new Response(bytes, {
    status: 200,
    headers: {
      "Content-Type": tipo,
      "Content-Length": String(bytes.byteLength),
      "Cache-Control": "private, max-age=300",
      "X-Content-Type-Options": "nosniff",
      "X-Request-Id": requestId,
    },
  });
}
