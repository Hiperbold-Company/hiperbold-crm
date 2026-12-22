/**
 * GET /api/v1/contacts/{id}/avatar — serve a foto de perfil do contato.
 *
 * O bucket `whatsapp-media` é PRIVADO, então a tela não pode apontar direto
 * para o objeto. Esta rota resolve o contato dentro da organização ativa,
 * assina uma URL curta e redireciona.
 *
 * Por que redirecionar em vez de devolver o binário: assim o browser baixa a
 * imagem direto do Storage e ela entra no cache dele — o app não vira proxy de
 * imagem em toda rolagem da lista de conversas.
 *
 * Contato anonimizado NUNCA devolve foto, mesmo que sobrasse arquivo: a
 * anonimização é irreversível por contrato, e uma rota de leitura não pode ser
 * a brecha que devolve o rosto de quem pediu remoção.
 *
 * ─── Dois modos de autenticação (#3420) ──────────────────────────────────────
 * A mesma dualidade das demais rotas de `/api/v1/*` (`lib/api/auth-dual.ts`):
 *
 *  a) Sessão do navegador (cookie) → `loadAuthUser` + `orgAtivaDaApi`, o
 *     caminho de SEMPRE desta rota, intocado por completo: a tela continua
 *     recebendo o mesmo 307, o mesmo `Cache-Control` e o mesmo 404.
 *  b) Cabeçalho `authorization` com um Bearer `dsk_…` de escopo
 *     `contacts:read` →
 *     `resolveAuthDual`, e a organização sai da LINHA DO TOKEN, nunca do path
 *     nem de query. Um Bearer de uma organização não alcança contato de outra.
 *     Token inválido/expirado fecha em 401; token válido sem `contacts:read`
 *     fecha em 403 — as mesmas recusas de todas as irmãs Dual.
 *
 * ⚠️ NÃO BASTA o handler: o `proxy.ts` roda ANTES de qualquer route handler e
 * só reconhece cookie de sessão. Sem a entrada de
 * `lib/auth/public-paths.ts` para `/api/v1/contacts/{id}/avatar`, todo Bearer
 * recebe 401 do proxy antes de chegar aqui e a porta (b) é inalcançável.
 * "Público" ali quer dizer "o proxy não decide", nunca "sem autenticação".
 */
import { randomUUID } from "node:crypto";
import type { NextRequest } from "next/server";

import { resolveAuthDual, tetoDeEscritaDoToken } from "@/lib/api/auth-dual";
import { atorDoAudit, autorizarAdministracao, traducaoDe } from "@/lib/api/auth-dual-admin";
import { lerMultipartComTeto } from "@/lib/api/multipart-com-teto";
import { fail, ok } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import { requireRole } from "@/lib/auth/require-role";
import { pareceSvg } from "@/lib/branding/logo-arquivo";
import {
  BUCKET_DO_AVATAR,
  ORIGEM_MANUAL,
  ORIGEM_WHATSAPP,
  TAMANHO_MAXIMO_DO_AVATAR,
  caminhoDeAvatarDaOrganizacao,
  caminhoDoAvatarManual,
  farejarTipo,
  podeApagarAvatarManual,
} from "@/lib/contacts/avatar-manual";
import { requireSupportWrite } from "@/lib/impersonate/support";
import { extractBearer } from "@/lib/mcp/auth";
import { createAdminClient } from "@/lib/supabase/admin";

export const dynamic = "force-dynamic";

/** Vida da URL assinada. Curta de propósito: se vazar, expira sozinha. */
const SIGNED_TTL_SECONDS = 300;

/**
 * Quanto o browser guarda o próprio redirect.
 *
 * Sem isto a lista de conversas refazia a rota inteira — sessão, organização
 * ativa, SELECT em `contacts` e `createSignedUrl` — uma vez por foto, a cada
 * render. Com 39 contatos com foto numa instalação pequena isso é ~3s de
 * trabalho de servidor por carga de lista, e o Realtime invalida a lista a cada
 * mensagem que chega.
 *
 * `private` é obrigatório e não é detalhe: a autorização desta rota é por
 * organização (a da sessão ou a da LINHA DO TOKEN), então um cache
 * compartilhado (CDN, proxy) que guardasse a resposta serviria o rosto de um
 * contato para outro tenant.
 *
 * Tem que ser MENOR que SIGNED_TTL_SECONDS, senão o browser reusa um redirect
 * que aponta para uma assinatura já vencida e a foto some. A folga de 60s cobre
 * o caso de o redirect ser seguido no último instante da janela.
 */
const BROWSER_CACHE_SECONDS = 240;

export async function GET(
  req: NextRequest,
  ctx: { params: Promise<{ id: string }> },
): Promise<Response> {
  const requestId = randomUUID();
  const { id } = await ctx.params;

  // Porta (b) — servidor. Entra só quem mandou um Bearer no `authorization`:
  // o `resolveAuthDual` é o MESMO das demais rotas v1, e a organização vem da
  // LINHA DO TOKEN, nunca do path, então um token de uma organização não
  // alcança contato de outra. Sem Bearer, o ramo (a) de baixo roda intocado.
  let orgId: string;
  if (extractBearer(req.headers.get("authorization"))) {
    const authz = await resolveAuthDual(req, {
      requestId,
      resource: "contacts",
      role: "viewer",
      scope: "contacts:read",
      // Esta leitura já conta no teto de ESCRITA logo abaixo (balde `contacts`,
      // cobrado pela cerca de escrita); contar também no de leitura gastaria a
      // cota duas vezes pela mesma requisição.
      tetoDeLeitura: false,
    });
    if (!authz.ok) return authz.response;
    // Esta rota está em PUBLIC_PATHS, logo não há estrangulamento a montante:
    // o que não for contado aqui não é contado em lugar nenhum. É o par
    // chamada + return que a varredura viva
    // (`tests/unit/rotas-bearer-aplicam-teto-de-escrita.test.ts`) cobra de
    // TODA rota que chama resolveAuthDual.
    const teto = await tetoDeEscritaDoToken(authz, "contacts", requestId);
    if (teto) return teto;
    orgId = authz.organizationId;
  } else {
    // Porta (a) — navegador. D-092: gate único de leitura (papel efetivo e MFA
    // da sessão), não só a RLS.
    const sessao = await requireRole("viewer", { requestId, resource: "contacts" });
    if (!sessao.ok) return sessao.response;
    orgId = sessao.org.orgId;
  }

  const admin = createAdminClient();
  // Service role bypassa RLS: o filtro por organization_id é obrigatório e vem
  // da sessão ou da LINHA DO TOKEN, nunca do path (doutrina do CLAUDE.md).
  const { data: contato } = await admin
    .from("contacts")
    .select("id, avatar_storage_path, is_anonymized")
    .eq("id", id)
    .eq("organization_id", orgId)
    .maybeSingle();

  const row = contato as
    | { id?: string; avatar_storage_path?: string | null; is_anonymized?: boolean }
    | null;
  if (!row?.avatar_storage_path || row.is_anonymized) {
    // 404 e não erro: "sem foto" é o estado normal da maioria dos contatos, e o
    // <AvatarFallback> das iniciais assume sozinho.
    return new Response(null, { status: 404 });
  }

  // O caminho é LIDO DO BANCO e a assinatura roda como service role, que não
  // passa por RLS no Storage: só se assina uma das duas formas que o produto
  // grava, sob a organização da linha (`<org>/avatars/<contato>.jpg`, do cron,
  // ou `<org>/avatars/manual/<uuid>.<ext>`, da equipe). Um caminho gravado fora
  // delas (escrita direta, dado legado) não vira URL do arquivo de outra
  // organização. O id é o da LINHA (forma canônica do banco), não o do path.
  if (!caminhoDeAvatarDaOrganizacao(row.avatar_storage_path, orgId, row.id ?? id)) {
    return new Response(null, { status: 404 });
  }

  const { data: signed, error } = await admin.storage
    .from(BUCKET_DO_AVATAR)
    .createSignedUrl(row.avatar_storage_path, SIGNED_TTL_SECONDS);

  if (error || !signed?.signedUrl) {
    return new Response(null, { status: 404 });
  }

  // Response.redirect() devolve headers imutáveis — não dá pra anexar o
  // Cache-Control depois. Por isso o 307 é montado à mão.
  return new Response(null, {
    status: 307,
    headers: {
      Location: signed.signedUrl,
      "Cache-Control": `private, max-age=${BROWSER_CACHE_SECONDS}`,
    },
  });
}

/**
 * POST /api/v1/contacts/{id}/avatar — a equipe coloca a foto do contato
 * (oficial #5751, migration 1238).
 *
 * Quem não tem foto no WhatsApp — prospecção, lead de formulário, fornecedor —
 * ficava só com as iniciais. Aqui a equipe envia uma imagem. Não converte, não
 * recorta, não redimensiona; não apaga a foto do WhatsApp (o objeto do cron
 * pertence ao cron e volta sozinho depois de um DELETE).
 *
 * Segurança, na ordem em que roda:
 *  1. `requireSupportWrite` antes de tudo — sessão de suporte só-leitura não escreve.
 *  2. Papel `agent+`, o MESMO piso de quem edita o contato (PATCH de
 *     `contacts/[id]`), por sessão ou token `mcp:write` (`autorizarAdministracao`).
 *     A organização sai da sessão ou da linha do token, nunca do corpo nem do path.
 *  3. O contato é lido pelo cliente da autorização (RLS na sessão): contato de
 *     outra organização, ou que o atendente não enxerga, é 404.
 *  4. Teto de corpo antes do parse; SVG recusado; tipo decidido pelos BYTES
 *     (`farejarTipo`), nunca pelo `file.type` nem pela extensão.
 *  5. Caminho `<org da sessão>/avatars/manual/<uuid>.<ext>` — nome nosso, nada
 *     do cliente dentro. Bucket privado; a leitura é pelo GET, com URL assinada.
 */
export async function POST(
  req: NextRequest,
  ctx: { params: Promise<{ id: string }> },
): Promise<Response> {
  const supportDenied = await requireSupportWrite();
  if (supportDenied) return supportDenied;

  const requestId = randomUUID();
  const { id } = await ctx.params;

  const authz = await autorizarAdministracao(req, {
    requestId,
    resource: "contacts",
    role: "agent",
    escrita: true,
  });
  if (!authz.ok) return authz.response;
  const t = traducaoDe(authz);
  const orgId = authz.organizationId;

  const { data: contato } = await authz.supabase
    .from("contacts")
    .select("id, is_anonymized, avatar_storage_path, avatar_source")
    .eq("id", id)
    .eq("organization_id", orgId)
    .maybeSingle();

  const atual = contato as {
    id?: string;
    is_anonymized?: boolean;
    avatar_storage_path?: string | null;
    avatar_source?: string | null;
  } | null;

  if (!atual?.id) {
    return fail("not_found", t("Contato não encontrado."), 404, { requestId });
  }

  // Anonimização é irreversível (LGPD): aceitar imagem aqui reintroduziria o
  // rosto de quem pediu remoção. Mesmo critério do GET.
  if (atual.is_anonymized) {
    return fail(
      "contact_anonymized",
      t("Contato anonimizado não recebe imagem: a anonimização é irreversível."),
      409,
      { requestId },
    );
  }

  // Teto de corpo ANTES de materializar o multipart (chunked inclusive).
  const leitura = await lerMultipartComTeto(req, TAMANHO_MAXIMO_DO_AVATAR);
  if (!leitura.ok && leitura.motivo === "grande") {
    return fail("payload_too_large", t("A imagem precisa ter até 2 MB."), 413, { requestId });
  }
  const file = leitura.ok ? leitura.form.get("file") : null;
  if (!(file instanceof File)) {
    return fail("validation_failed", t("Campo 'file' (multipart) obrigatório."), 422, { requestId });
  }
  if (file.size > TAMANHO_MAXIMO_DO_AVATAR) {
    return fail("payload_too_large", t("A imagem precisa ter até 2 MB."), 413, { requestId });
  }

  const bytes = new Uint8Array(await file.arrayBuffer());

  // SVG pode executar script quando aberto direto do endereço da imagem — a
  // mesma recusa, e o mesmo motivo, do upload de logo.
  if (pareceSvg(bytes)) {
    return fail(
      "avatar_svg_recusado",
      t("SVG não é aceito como foto de contato. Envie a mesma imagem em JPG ou PNG."),
      415,
      { requestId },
    );
  }

  // O tipo sai dos BYTES. O declarado entra só no log: é o campo que o atacante escolhe.
  const tipo = farejarTipo(bytes);
  if (!tipo) {
    return fail("unsupported_media_type", t("A imagem precisa ser JPG ou PNG."), 415, {
      requestId,
      details: { content_type_declarado: file.type || null },
    });
  }

  // `uuid` no nome: duas trocas simultâneas no mesmo contato não se apagam.
  const caminho = caminhoDoAvatarManual(orgId, tipo, randomUUID());

  const admin = createAdminClient();
  const { error: erroUp } = await admin.storage
    .from(BUCKET_DO_AVATAR)
    .upload(caminho, bytes, { contentType: tipo, upsert: false });
  if (erroUp) {
    return fail("internal_error", t("Erro ao subir a imagem."), 500, { requestId });
  }

  const { data: gravadas, error: erroGravacao } = await admin
    .from("contacts")
    .update({
      avatar_storage_path: caminho,
      avatar_source: ORIGEM_MANUAL,
      avatar_updated_at: new Date().toISOString(),
    })
    .eq("id", id)
    .eq("organization_id", orgId)
    // A conferência de cima é uma LEITURA; entre ela e esta escrita cabe o
    // upload inteiro, e a anonimização pode rodar nesse meio.
    .eq("is_anonymized", false)
    .select("id");

  if (erroGravacao) {
    void admin.storage.from(BUCKET_DO_AVATAR).remove([caminho]);
    return fail("internal_error", t("Erro ao gravar a imagem no contato."), 500, { requestId });
  }
  if (!gravadas?.length) {
    // Anonimizado (ou apagado) durante o upload: o arquivo novo sai na hora.
    void admin.storage.from(BUCKET_DO_AVATAR).remove([caminho]);
    return fail(
      "contact_anonymized",
      t("Contato anonimizado não recebe imagem: a anonimização é irreversível."),
      409,
      { requestId },
    );
  }

  // Só apaga o anterior se era NOSSO, e pela cerca de prefixo (service_role ignora RLS).
  if (
    atual.avatar_source === ORIGEM_MANUAL &&
    atual.avatar_storage_path !== caminho &&
    podeApagarAvatarManual(atual.avatar_storage_path, orgId)
  ) {
    void admin.storage.from(BUCKET_DO_AVATAR).remove([atual.avatar_storage_path]);
  }

  await audit({
    action: "contacts.avatar_uploaded",
    ...atorDoAudit(authz),
    organizationId: orgId,
    resourceType: "contact",
    resourceId: id,
    requestId,
    metadata: {
      via: authz.via,
      tipo_declarado: file.type || null,
      tipo_medido: tipo,
      bytes: file.size,
      anterior_era_manual: atual.avatar_source === ORIGEM_MANUAL,
    },
  });

  return ok({ avatar_source: ORIGEM_MANUAL, avatar_storage_path: caminho }, { requestId });
}

/**
 * DELETE /api/v1/contacts/{id}/avatar — desfaz a foto manual; sem foto manual,
 * pede ao cron a foto do WhatsApp de novo (nada é apagado).
 *
 * Volta ao estado de antes: `avatar_source` = 'whatsapp', caminho e carimbo
 * NULL. O cron visita o contato na próxima varredura e, se o WhatsApp tiver
 * foto, ela reaparece; senão, iniciais. Mesma autorização do POST. A foto do
 * WhatsApp não se remove por aqui: ela pertence ao cron.
 */
export async function DELETE(
  req: NextRequest,
  ctx: { params: Promise<{ id: string }> },
): Promise<Response> {
  const supportDenied = await requireSupportWrite();
  if (supportDenied) return supportDenied;

  const requestId = randomUUID();
  const { id } = await ctx.params;

  const authz = await autorizarAdministracao(req, {
    requestId,
    resource: "contacts",
    role: "agent",
    escrita: true,
  });
  if (!authz.ok) return authz.response;
  const t = traducaoDe(authz);
  const orgId = authz.organizationId;

  const { data: contato } = await authz.supabase
    .from("contacts")
    .select("id, avatar_storage_path, avatar_source")
    .eq("id", id)
    .eq("organization_id", orgId)
    .maybeSingle();

  const atual = contato as {
    id?: string;
    avatar_storage_path?: string | null;
    avatar_source?: string | null;
  } | null;

  if (!atual?.id) {
    return fail("not_found", t("Contato não encontrado."), 404, { requestId });
  }

  if (atual.avatar_source !== ORIGEM_MANUAL) {
    // "Atualizar foto do WhatsApp": nada se apaga. O carimbo vira o mais antigo
    // possível (não nulo), a varredura pega o contato em seguida e a foto atual
    // segue na tela até o cron trocá-la.
    const { error: erroPedido } = await createAdminClient()
      .from("contacts")
      .update({ avatar_updated_at: new Date(0).toISOString() })
      .eq("id", id)
      .eq("organization_id", orgId)
      .eq("is_anonymized", false)
      .eq("avatar_source", ORIGEM_WHATSAPP);
    if (erroPedido) {
      return fail("internal_error", t("Erro ao pedir a foto do WhatsApp."), 500, { requestId });
    }
    // `era_manual: false`: ninguém apagou imagem da equipe; a foto atual saiu para ser trocada.
    await audit({
      action: "contacts.avatar_removed",
      ...atorDoAudit(authz),
      organizationId: orgId,
      resourceType: "contact",
      resourceId: id,
      requestId,
      metadata: { via: authz.via, era_manual: false },
    });
    return ok({ avatar_source: atual.avatar_source ?? ORIGEM_WHATSAPP, removida: false }, { requestId });
  }

  const caminhoAnterior = atual.avatar_storage_path ?? null;

  const admin = createAdminClient();
  const { error } = await admin
    .from("contacts")
    .update({
      avatar_storage_path: null,
      avatar_source: ORIGEM_WHATSAPP,
      avatar_updated_at: null,
    })
    .eq("id", id)
    .eq("organization_id", orgId)
    .eq("avatar_source", ORIGEM_MANUAL);

  if (error) {
    return fail("internal_error", t("Erro ao remover a imagem do contato."), 500, { requestId });
  }

  if (podeApagarAvatarManual(caminhoAnterior, orgId)) {
    void admin.storage.from(BUCKET_DO_AVATAR).remove([caminhoAnterior]);
  }

  await audit({
    action: "contacts.avatar_removed",
    ...atorDoAudit(authz),
    organizationId: orgId,
    resourceType: "contact",
    resourceId: id,
    requestId,
    metadata: { via: authz.via, era_manual: true },
  });

  return ok({ avatar_source: ORIGEM_WHATSAPP, removida: true }, { requestId });
}
