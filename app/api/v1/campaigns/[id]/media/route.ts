import { requireSupportWrite } from "@/lib/impersonate/support";
/**
 * POST /api/v1/campaigns/:id/media — sobe a IMAGEM da campanha (multipart `file`).
 *
 * Migration 1091. Só JPG/PNG até 5 MB, decidido pelos BYTES lidos (nunca pelo
 * `type` que o navegador declara nem pelo `Content-Length`). O caminho é gerado
 * AQUI — `{org}/campanhas/{campanha}/{uuid}.{jpg|png}` no `whatsapp-media` — e o
 * nome que o cliente mandou só volta saneado, para exibir.
 *
 * A rota NÃO grava na linha da campanha: quem liga a imagem é o PATCH ao
 * salvar. Sair da tela sem salvar não perde a imagem que estava antes; o
 * arquivo que sobrou sem dono sai na poda (`fn_enfileirar_imagens_de_campanha_orfas`,
 * chamada pelo cron `media-retention`).
 *
 * Papel `manager` (o mesmo da edição) e só em rascunho: depois da preparação o
 * conteúdo está congelado nos destinatários.
 */
import { randomUUID } from "node:crypto";
import { type NextRequest } from "next/server";

import { checkRateLimit } from "@/lib/ai/dispatcher/rate-limit";
import { audit } from "@/lib/audit";
import { fail, ok } from "@/lib/api/wrappers";
import { requireRole } from "@/lib/auth/require-role";
import { isCampaignMediaPathOwnedBy } from "@/lib/messaging/media/upload-validation";
import {
  BUCKET_DA_IMAGEM_DA_CAMPANHA,
  detectarImagem,
  extensaoDaImagem,
  nomeDeExibicaoDaImagem,
  TETO_DA_IMAGEM_BYTES,
} from "@/lib/campanhas/imagem";
import { ehEditavel } from "@/lib/campanhas/maquina-de-estados";
import type { StatusDaCampanha } from "@/lib/campanhas/tipos";
import { traduzir } from "@/lib/i18n/dicionario";
import { logger } from "@/lib/logger";
import { createAdminClient } from "@/lib/supabase/admin";

export const dynamic = "force-dynamic";

/** Folga do multipart (fronteiras e cabeçalhos) sobre o teto do arquivo. */
const FOLGA_DO_MULTIPART = 1_048_576;

/** Teto de uploads por janela: troca de imagem é gesto de tela, não rajada. */
const TETO_DE_UPLOADS_POR_USUARIO = 20;
const TETO_DE_UPLOADS_POR_ORGANIZACAO = 60;
const JANELA_DE_UPLOADS_S = 60;

export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
): Promise<Response> {
  const supportDenied = await requireSupportWrite();
  if (supportDenied) return supportDenied;

  const requestId = randomUUID();
  const authz = await requireRole("manager", { requestId, resource: "campaigns" });
  if (!authz.ok) return authz.response;
  const t = (texto: string) => traduzir(texto, authz.user.idioma);
  const orgId = authz.org.orgId;
  const { id } = await params;

  // Limite de frequência por usuário e por organização, antes de ler o corpo.
  const porUsuario = await checkRateLimit(
    `campanha-imagem:${authz.user.id}`,
    TETO_DE_UPLOADS_POR_USUARIO,
    JANELA_DE_UPLOADS_S,
  );
  const barrou = porUsuario.allowed
    ? await checkRateLimit(`campanha-imagem-org:${orgId}`, TETO_DE_UPLOADS_POR_ORGANIZACAO, JANELA_DE_UPLOADS_S)
    : porUsuario;
  if (!barrou.allowed) {
    return fail("rate_limited", t("Muitos envios de imagem seguidos. Tente em um minuto."), 429, {
      requestId,
      headers: {
        "Retry-After": String(JANELA_DE_UPLOADS_S),
        "X-RateLimit-Limit": String(barrou.limit),
        "X-RateLimit-Remaining": String(Math.max(0, barrou.limit - barrou.count)),
      },
    });
  }

  // A organização é a da SESSÃO: campanha de outra organização é 404, igual a
  // inexistente. Cliente admin porque a escrita no Storage é por service role.
  const admin = createAdminClient();
  const { data: campanha } = await admin
    .from("campaigns")
    .select("id, status")
    .eq("organization_id", orgId)
    .eq("id", id)
    .maybeSingle();
  if (!campanha) {
    return fail("campanha_nao_encontrada", t("Campanha não encontrada."), 404, { requestId });
  }
  if (!ehEditavel((campanha as { status: StatusDaCampanha }).status)) {
    return fail(
      "state_conflict",
      t("Só um rascunho aceita trocar a imagem."),
      409,
      { requestId },
    );
  }

  // O tamanho declarado é exigido ANTES de bufferizar: sem ele (corpo fatiado) ou
  // com lixo, o `formData()` leria um corpo de qualquer tamanho. O teto
  // autoritativo é o dos bytes lidos, abaixo.
  const bruto = req.headers.get("content-length");
  const declarado = bruto !== null && /^\d+$/.test(bruto.trim()) ? Number(bruto) : null;
  if (declarado === null) {
    return fail("length_required", t("Dados inválidos."), 411, { requestId });
  }
  if (declarado > TETO_DA_IMAGEM_BYTES + FOLGA_DO_MULTIPART) {
    return fail("payload_too_large", t("A imagem precisa ter até 5 MB."), 413, {
      requestId,
      details: { motivo: "tamanho" },
    });
  }

  const form = await req.formData().catch(() => null);
  const file = form?.get("file");
  if (!(file instanceof File)) {
    return fail("validation_failed", t("Campo 'file' (multipart) obrigatório."), 422, { requestId });
  }
  if (file.size > TETO_DA_IMAGEM_BYTES) {
    return fail("payload_too_large", t("A imagem precisa ter até 5 MB."), 413, {
      requestId,
      details: { motivo: "tamanho" },
    });
  }
  const bytes = new Uint8Array(await file.arrayBuffer());
  if (bytes.byteLength > TETO_DA_IMAGEM_BYTES) {
    return fail("payload_too_large", t("A imagem precisa ter até 5 MB."), 413, {
      requestId,
      details: { motivo: "tamanho" },
    });
  }
  const mime = detectarImagem(bytes);
  if (!mime) {
    return fail("unsupported_media_type", t("A imagem precisa ser JPG ou PNG."), 415, {
      requestId,
      details: { motivo: "tipo" },
    });
  }
  if (bytes.byteLength === 0) {
    return fail("validation_failed", t("Arquivo vazio."), 422, { requestId });
  }

  // O id que monta o caminho é o LIDO DO BANCO, nunca o cru da URL.
  const campanhaId = (campanha as { id: string }).id;
  const caminho = `${orgId}/campanhas/${campanhaId}/${randomUUID()}.${extensaoDaImagem(mime)}`;
  const { error: erroUp } = await admin.storage
    .from(BUCKET_DA_IMAGEM_DA_CAMPANHA)
    .upload(caminho, bytes, { contentType: mime, upsert: false });
  if (erroUp) {
    logger.error("[campanhas/media] upload falhou", { detalhe: erroUp.message, requestId });
    return fail("internal_error", t("Erro ao subir a imagem."), 500, { requestId });
  }

  await audit({
    organizationId: orgId,
    actorUserId: authz.user.id,
    action: "campaign.media_uploaded",
    resourceType: "campaigns",
    resourceId: campanhaId,
    requestId,
    metadata: { storage_path: caminho, mime, size_bytes: bytes.byteLength },
  });

  return ok(
    {
      storage_path: caminho,
      mime,
      filename: nomeDeExibicaoDaImagem(file.name),
      size_bytes: bytes.byteLength,
    },
    { status: 201, requestId },
  );
}

/** Validade do link da miniatura: o tempo de a tela pintar a prévia, não de guardar. */
const VALIDADE_DA_PREVIA_S = 300;

/**
 * GET /api/v1/campaigns/:id/media[?path=...] — URL assinada para a miniatura.
 *
 * Sem `path`, é a imagem já ligada à campanha. Com `path`, é a imagem recém-subida
 * e ainda não salva — aceita só se o caminho é desta organização E desta campanha
 * (`isCampaignMediaPathOwnedBy`), nunca o que o cliente quiser assinar.
 * Leitura: não audita.
 */
export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
): Promise<Response> {
  const requestId = randomUUID();
  const authz = await requireRole("viewer", { requestId, resource: "campaigns" });
  if (!authz.ok) return authz.response;
  const t = (texto: string) => traduzir(texto, authz.user.idioma);
  const orgId = authz.org.orgId;
  const { id } = await params;

  const admin = createAdminClient();
  const { data: campanha } = await admin
    .from("campaigns")
    .select("id, media_storage_path")
    .eq("organization_id", orgId)
    .eq("id", id)
    .maybeSingle();
  if (!campanha) {
    return fail("campanha_nao_encontrada", t("Campanha não encontrada."), 404, { requestId });
  }

  const pedido = new URL(req.url).searchParams.get("path");
  let caminho: string | null;
  if (pedido) {
    if (!isCampaignMediaPathOwnedBy(pedido, orgId, (campanha as { id: string }).id)) {
      return fail("validation_failed", t("Essa imagem não é desta campanha."), 400, { requestId });
    }
    caminho = pedido;
  } else {
    caminho = (campanha as { media_storage_path: string | null }).media_storage_path ?? null;
  }
  if (!caminho) {
    return fail("not_found", t("Esta campanha não tem imagem."), 404, { requestId });
  }

  const { data: assinada, error } = await admin.storage
    .from(BUCKET_DA_IMAGEM_DA_CAMPANHA)
    .createSignedUrl(caminho, VALIDADE_DA_PREVIA_S);
  if (error || !assinada?.signedUrl) {
    logger.error("[campanhas/media] link da prévia falhou", { detalhe: error?.message, requestId });
    return fail("internal_error", t("Não foi possível carregar a imagem."), 500, { requestId });
  }
  return ok({ url: assinada.signedUrl }, { requestId });
}
