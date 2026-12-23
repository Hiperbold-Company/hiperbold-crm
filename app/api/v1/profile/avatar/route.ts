/**
 * POST /api/v1/profile/avatar: a pessoa envia a PRÓPRIA foto (multipart, campo `file`).
 * DELETE: tira a foto.
 *
 * Não existe parâmetro de usuário: o id vem da sessão, o caminho é montado com ele e o
 * `updateUser` da sessão só alcança a própria linha. Um `user_id` no corpo é ignorado.
 *
 * A ordem: sessão (com o segundo fator provado, quando há), limite por pessoa, teto (sem ler o corpo inteiro), tipo pelos BYTES, sobe,
 * grava e só então apaga a anterior e o que sobrou na pasta. Invertida, uma falha deixaria a pessoa sem foto.
 */
import { randomUUID } from "node:crypto";
import type { NextRequest } from "next/server";

import { checkRateLimit } from "@/lib/ai/dispatcher/rate-limit";
import { lerCorpoComTeto } from "@/lib/api/corpo-com-teto";
import { fail, ok } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import { invalidarUsuario } from "@/lib/auth/cache-curto";
import { loadAuthUser, mfaEmDivida } from "@/lib/auth/server";
import { ipDoCliente } from "@/lib/http/ip-do-cliente";
import { traduzir } from "@/lib/i18n/dicionario";
import { requireSupportWrite } from "@/lib/impersonate/support";
import { logger } from "@/lib/logger";
import {
  BUCKET_DO_AVATAR_DO_PERFIL,
  caminhoDoAvatar,
  FALHA_AO_ENVIAR,
  FALHA_AO_REMOVER,
  farejarTipoDeAvatar,
  RECUSA_DE_FORMATO,
  RECUSA_DE_TAMANHO,
  RECUSA_POR_EXCESSO,
  SESSAO_EXPIRADA,
  TAMANHO_MAXIMO_DO_AVATAR_DO_PERFIL,
  urlDoAvatar,
} from "@/lib/profile/avatar";
import {
  apagarAvatarAnterior,
  apagarObjetoDoAvatar,
  lerAvatarGravado,
  limparAvataresForaDeUso,
} from "@/lib/profile/avatar-servidor";
import { createAdminClient } from "@/lib/supabase/admin";
import { createClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";

/** 10 trocas por pessoa a cada 5 minutos: a mesma régua do logo. */
const TETO_POR_USUARIO = 10;
const JANELA_SEGUNDOS = 300;
const SEGUNDO_FATOR_PENDENTE = "Confirme a verificação em duas etapas.";
/** Folga do envelope multipart sobre o teto do arquivo. */
const FOLGA_DO_ENVELOPE = 64 * 1024;

async function auditar(req: NextRequest, userId: string, requestId: string, definido: boolean): Promise<void> {
  await audit({
    action: "profile.updated",
    actorUserId: userId,
    organizationId: null,
    resourceType: "user",
    resourceId: userId,
    requestId,
    ip: ipDoCliente(req.headers),
    userAgent: req.headers.get("user-agent") ?? null,
    metadata: { fields_changed: ["avatar_url"], avatar_definido: definido },
  });
}

export async function POST(req: NextRequest): Promise<Response> {
  const supportDenied = await requireSupportWrite();
  if (supportDenied) return supportDenied;
  const requestId = randomUUID();

  const user = await loadAuthUser();
  if (!user) return fail("unauthenticated", SESSAO_EXPIRADA, 401, { requestId });
  const t = (s: string) => traduzir(s, user.idioma);
  if (await mfaEmDivida()) return fail("mfa_required", t(SEGUNDO_FATOR_PENDENTE), 403, { requestId });

  const limite = await checkRateLimit(`profile-avatar:${user.id}`, TETO_POR_USUARIO, JANELA_SEGUNDOS);
  if (!limite.allowed) {
    return fail("rate_limited", t(RECUSA_POR_EXCESSO), 429, {
      requestId,
      headers: { "Retry-After": String(JANELA_SEGUNDOS) },
    });
  }

  const corpo = await lerCorpoComTeto(req, TAMANHO_MAXIMO_DO_AVATAR_DO_PERFIL + FOLGA_DO_ENVELOPE, {
    requestId,
    idioma: user.idioma,
    acimaDoTeto: t(RECUSA_DE_TAMANHO),
  });
  if (!corpo.ok) return corpo.response;
  const form = await corpo.corpo.formData().catch(() => null);
  const arquivo = form?.get("file");
  if (!(arquivo instanceof File)) return fail("validation_failed", t(FALHA_AO_ENVIAR), 422, { requestId });
  if (arquivo.size > TAMANHO_MAXIMO_DO_AVATAR_DO_PERFIL) {
    return fail("payload_too_large", t(RECUSA_DE_TAMANHO), 413, { requestId });
  }

  // SVG também para aqui: servido pela nossa rota, ele executaria script no nosso endereço.
  const bytes = new Uint8Array(await arquivo.arrayBuffer());
  const tipo = farejarTipoDeAvatar(bytes);
  if (!tipo) {
    return fail("unsupported_media_type", t(RECUSA_DE_FORMATO), 415, {
      requestId,
      details: { content_type_declarado: arquivo.type || null },
    });
  }

  const arquivoId = randomUUID();
  const caminho = caminhoDoAvatar(user.id, arquivoId);
  const { error: erroUpload } = await createAdminClient()
    .storage.from(BUCKET_DO_AVATAR_DO_PERFIL)
    .upload(caminho, bytes, { contentType: tipo, upsert: false });
  if (erroUpload) {
    logger.error("[profile/avatar] upload falhou", { requestId, detalhe: erroUpload.message });
    return fail("internal_error", t(FALHA_AO_ENVIAR), 500, { requestId });
  }

  // Relida aqui, e não da sessão: outro envio pode ter gravado a dele neste meio-tempo.
  const antes = await lerAvatarGravado(user.id);
  const url = urlDoAvatar(user.id, arquivoId);
  const { error: erroGravacao } = await (await createClient()).auth.updateUser({ data: { avatar_url: url } });
  if (erroGravacao) {
    logger.error("[profile/avatar] gravação falhou", { requestId, detalhe: erroGravacao.message });
    await apagarObjetoDoAvatar(caminho);
    return fail("internal_error", t(FALHA_AO_ENVIAR), 500, { requestId });
  }

  // O usuário fica em cache curto: sem isto, o menu seguiria com a foto velha.
  invalidarUsuario(user.id);
  await apagarAvatarAnterior(user.avatar_url, user.id);
  await limparAvataresForaDeUso(user.id, [antes.lida ? antes.caminho : null, caminho]);
  await auditar(req, user.id, requestId, true);
  return ok({ avatar_url: url }, { requestId });
}

export async function DELETE(req: NextRequest): Promise<Response> {
  const supportDenied = await requireSupportWrite();
  if (supportDenied) return supportDenied;
  const requestId = randomUUID();

  const user = await loadAuthUser();
  if (!user) return fail("unauthenticated", SESSAO_EXPIRADA, 401, { requestId });

  if (await mfaEmDivida()) {
    return fail("mfa_required", traduzir(SEGUNDO_FATOR_PENDENTE, user.idioma), 403, { requestId });
  }

  const { error } = await (await createClient()).auth.updateUser({ data: { avatar_url: null } });
  if (error) {
    logger.error("[profile/avatar] remoção falhou", { requestId, detalhe: error.message });
    return fail("internal_error", traduzir(FALHA_AO_REMOVER, user.idioma), 500, { requestId });
  }

  invalidarUsuario(user.id);
  await apagarAvatarAnterior(user.avatar_url, user.id);
  await auditar(req, user.id, requestId, false);
  return ok({ avatar_url: null }, { requestId });
}
