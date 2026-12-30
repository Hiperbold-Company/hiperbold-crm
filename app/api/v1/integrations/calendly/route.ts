/**
 * /api/v1/integrations/calendly — conectar, ajustar e desconectar o Calendly da
 * empresa ativa.
 *
 *   GET    estado, sem segredo nenhum;
 *   POST   conectar: { token, event_type_id, owner_user_id, etapa_ao_agendar_id?, etapa_ao_cancelar_id? }
 *   PATCH  mudar as escolhas sem trocar o token;
 *   DELETE desconectar (apaga a assinatura lá; a falha lá não segura a desconexão).
 *
 * Gerente para cima. A organização vem da sessão (`requireRole`), nunca do corpo.
 * O token pessoal do Calendly e a chave de assinatura ficam cifrados e NUNCA
 * voltam numa resposta. Com o recurso desligado na empresa, conectar e ajustar
 * recusam com 403 (desconectar continua possível).
 */
import { randomBytes, randomUUID } from "node:crypto";
import type { NextRequest } from "next/server";
import { z } from "zod";

import { fail, ok } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import { requireRole } from "@/lib/auth/require-role";
import {
  apagarAssinatura,
  assinaturasParaAUrl,
  contaDoToken,
  criarAssinatura,
  ErroDoCalendly,
} from "@/lib/calendly/cliente";
import { conferirEscolhas, importarReunioesFuturas } from "@/lib/calendly/conexao";
import {
  calendlyLigadoNaEmpresa,
  lerConfiguracaoDoCalendly,
  PROVEDOR_CALENDLY,
  type ConfiguracaoDoCalendly,
} from "@/lib/calendly/configuracao";
import { env } from "@/lib/env";
import { requireSupportWrite } from "@/lib/impersonate/support";
import { createAdminClient } from "@/lib/supabase/admin";
import { decryptWebhookSecret, encryptWebhookSecret } from "@/lib/webhooks/secrets";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const uuid = z.string().uuid();
const escolhasSchema = z.object({
  event_type_id: uuid,
  owner_user_id: uuid,
  etapa_ao_agendar_id: uuid.nullable().optional(),
  etapa_ao_cancelar_id: uuid.nullable().optional(),
});
const conectarSchema = escolhasSchema.extend({ token: z.string().trim().min(20).max(4000) }).strict();
const ajustarSchema = escolhasSchema.strict();

/** bytea vazio: as colunas são NOT NULL, e desconectar não pode deixar o segredo para trás. */
const SEGREDO_APAGADO = "\\x";

type Admin = ReturnType<typeof createAdminClient>;

async function lerIntegracao(admin: Admin, org: string) {
  return admin
    .from("tenant_integrations")
    .select("id, status, store_metadata, webhook_path_token, oauth_access_token_encrypted, last_sync_at")
    .eq("organization_id", org)
    .eq("provider", PROVEDOR_CALENDLY)
    .maybeSingle();
}

async function recursoLigado(admin: Admin, org: string): Promise<boolean> {
  const { data } = await admin.from("organizations").select("settings").eq("id", org).maybeSingle();
  return calendlyLigadoNaEmpresa((data as { settings?: unknown } | null)?.settings);
}

function urlDoWebhook(pathToken: string): string {
  const base = (env.NEXT_PUBLIC_APP_URL || "http://localhost:3000").replace(/\/$/, "");
  return `${base}/api/v1/webhooks/calendly/${pathToken}`;
}

function estadoPublico(linha: { status: string; store_metadata: unknown; last_sync_at: string | null } | null, ligado: boolean) {
  const config = linha ? lerConfiguracaoDoCalendly(linha.store_metadata) : null;
  const conectado = !!linha && linha.status === "healthy" && !!config;
  return {
    recurso_ligado: ligado,
    conectado,
    status: linha?.status ?? "disconnected",
    calendly_email: conectado ? config!.calendly_email : null,
    event_type_id: config?.event_type_id ?? null,
    owner_user_id: config?.owner_user_id ?? null,
    etapa_ao_agendar_id: config?.etapa_ao_agendar_id ?? null,
    etapa_ao_cancelar_id: config?.etapa_ao_cancelar_id ?? null,
    importadas: conectado ? config!.importadas : 0,
    conectado_em: conectado ? linha!.last_sync_at : null,
  };
}

export async function GET(): Promise<Response> {
  const requestId = randomUUID();
  const authz = await requireRole("manager", { requestId, resource: "calendly" });
  if (!authz.ok) return authz.response;
  const admin = createAdminClient();
  const [{ data, error }, ligado] = await Promise.all([lerIntegracao(admin, authz.org.orgId), recursoLigado(admin, authz.org.orgId)]);
  if (error) return fail("internal_error", "Não foi possível ler a integração.", 500, { requestId });
  return ok(estadoPublico(data, ligado), { requestId });
}

export async function POST(req: NextRequest): Promise<Response> {
  const negado = await requireSupportWrite();
  if (negado) return negado;
  const requestId = randomUUID();
  const authz = await requireRole("manager", { requestId, resource: "calendly" });
  if (!authz.ok) return authz.response;
  const org = authz.org.orgId;
  const parsed = conectarSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return fail("validation_failed", "Confira os campos.", 422, { requestId, details: parsed.error.flatten().fieldErrors });
  }
  const admin = createAdminClient();
  if (!(await recursoLigado(admin, org))) {
    return fail("forbidden", "Ligue o Calendly nesta empresa antes de conectar.", 403, { requestId });
  }
  const escolhas = await conferirEscolhas(admin, org, parsed.data);
  if (!escolhas.ok) return fail("validation_failed", escolhas.mensagem, 422, { requestId, details: { [escolhas.campo]: [escolhas.mensagem] } });

  const token = parsed.data.token;
  let conta: Awaited<ReturnType<typeof contaDoToken>>;
  try {
    conta = await contaDoToken(token);
  } catch (err) {
    const invalido = err instanceof ErroDoCalendly && err.codigo === "token_invalido";
    return fail(
      "validation_failed",
      invalido ? "O Calendly não aceitou este token. Gere um novo e cole de novo." : "Não foi possível falar com o Calendly agora.",
      invalido ? 422 : 502,
      { requestId },
    );
  }

  const { data: anterior } = await lerIntegracao(admin, org);
  const dados = parsed.data;
  const contaConfirmada = conta;
  const usuarioId = authz.user.id;

  // TRAVA CONTRA O DUPLO CLIQUE: a linha fica em `connecting` enquanto esta
  // chamada conecta e importa. A segunda chamada recebe 409 em vez de criar
  // outra assinatura e importar de novo. Trava velha (2 min) é retomada.
  const trava = await travarConexao(admin, org, anterior, requestId);
  if (trava === "ocupada") {
    return fail("state_conflict", "Uma conexão com o Calendly já está em andamento. Aguarde um instante.", 409, { requestId });
  }
  if (trava === "erro") return fail("internal_error", "Não foi possível iniciar a conexão.", 500, { requestId });

  let concluiu = false;
  try {
    const resposta = await conectarComATrava();
    concluiu = resposta.status < 300;
    return resposta;
  } finally {
    if (!concluiu) {
      await admin
        .from("tenant_integrations")
        .update({ status: anterior?.status && anterior.status !== "connecting" ? anterior.status : "disconnected", status_reason: null })
        .eq("organization_id", org)
        .eq("provider", PROVEDOR_CALENDLY)
        .eq("status", "connecting")
        .eq("status_reason", requestId);
    }
  }

  async function conectarComATrava(): Promise<Response> {
    const pathToken = (anterior?.webhook_path_token as string | undefined) ?? randomBytes(24).toString("hex");
    const url = urlDoWebhook(pathToken);
    const chave = randomBytes(32).toString("hex");

    let webhookUri: string;
    try {
      // A assinatura da conexão ANTERIOR (talvez de outra conta do Calendly, que
      // o token novo não enxerga): apagada com o token antigo, antes de criar a nova.
      await apagarAssinaturaAnterior(admin, anterior);
      // Assinatura antiga para a MESMA URL (reconexão): apaga e recria, porque a
      // chave nova só vale numa assinatura nova.
      for (const antiga of await assinaturasParaAUrl(token, { organizacao: contaConfirmada.organizacao, usuario: contaConfirmada.uri, url })) {
        await apagarAssinatura(token, antiga).catch(() => undefined);
      }
      webhookUri = await criarAssinatura(token, { url, organizacao: contaConfirmada.organizacao, usuario: contaConfirmada.uri, chave });
    } catch (err) {
      const semPermissao = err instanceof ErroDoCalendly && err.codigo === "token_invalido";
      return fail(
        "validation_failed",
        semPermissao
          ? "O token não tem permissão para webhooks. No Calendly, gere um token com acesso a webhooks e reuniões agendadas."
          : "O Calendly recusou a assinatura dos avisos. Tente de novo em alguns minutos.",
        semPermissao ? 422 : 502,
        { requestId },
      );
    }

    const [tokenCifrado, chaveCifrada] = await Promise.all([encryptWebhookSecret(admin, token), encryptWebhookSecret(admin, chave)]);
    if (!tokenCifrado || !chaveCifrada) {
      await apagarAssinatura(token, webhookUri).catch(() => undefined);
      return fail("internal_error", "A cifra de segredos não está configurada neste servidor.", 500, { requestId });
    }

    const config: ConfiguracaoDoCalendly = {
      calendly_user_uri: contaConfirmada.uri,
      calendly_org_uri: contaConfirmada.organizacao,
      calendly_email: contaConfirmada.email,
      webhook_uri: webhookUri,
      event_type_id: dados.event_type_id,
      owner_user_id: dados.owner_user_id,
      etapa_ao_agendar_id: dados.etapa_ao_agendar_id ?? null,
      etapa_ao_cancelar_id: dados.etapa_ao_cancelar_id ?? null,
      importadas: 0,
    };
    const { data: salvo, error } = await admin
      .from("tenant_integrations")
      .upsert(
        {
          organization_id: org,
          provider: PROVEDOR_CALENDLY,
          oauth_access_token_encrypted: tokenCifrado,
          webhook_secret_encrypted: chaveCifrada,
          webhook_path_token: pathToken,
          webhook_subscriptions: { [webhookUri]: { events: ["invitee.created", "invitee.canceled"] } },
          scopes: [],
          status: "healthy",
          status_reason: null,
          store_metadata: config,
          last_sync_at: new Date().toISOString(),
        },
        { onConflict: "organization_id,provider" },
      )
      .select("id")
      .single();
    if (error || !salvo) {
      await apagarAssinatura(token, webhookUri).catch(() => undefined);
      return fail("internal_error", "Não foi possível salvar a conexão.", 500, { requestId });
    }

    void audit({
      action: "calendly.connected",
      actorUserId: usuarioId,
      organizationId: org,
      resourceType: "tenant_integration",
      resourceId: salvo.id,
      requestId,
      metadata: { com_etapa_ao_agendar: !!config.etapa_ao_agendar_id, com_etapa_ao_cancelar: !!config.etapa_ao_cancelar_id },
    });

    const importacao = await importarReunioesFuturas(admin, { organizationId: org, token, config, requestId });
    const final = { ...config, importadas: importacao.importadas };
    await admin
      .from("tenant_integrations")
      .update({ store_metadata: final })
      .eq("organization_id", org)
      .eq("id", salvo.id);
    void audit({
      action: "calendly.import_finished",
      actorUserId: usuarioId,
      organizationId: org,
      resourceType: "tenant_integration",
      resourceId: salvo.id,
      requestId,
      metadata: importacao,
    });

    return ok(estadoPublico({ status: "healthy", store_metadata: final, last_sync_at: new Date().toISOString() }, true), {
      requestId,
    });

  }
}

const TRAVA_VELHA_MS = 2 * 60_000;

/** Cortesia: falha não impede a conexão nova (o 404 do caminho velho faz o Calendly desistir). */
async function apagarAssinaturaAnterior(
  admin: Admin,
  anterior: { store_metadata?: unknown; oauth_access_token_encrypted?: unknown } | null,
): Promise<void> {
  const config = anterior ? lerConfiguracaoDoCalendly(anterior.store_metadata) : null;
  if (!config?.webhook_uri || !anterior?.oauth_access_token_encrypted) return;
  const tokenAntigo = await decryptWebhookSecret(admin, String(anterior.oauth_access_token_encrypted)).catch(() => null);
  if (tokenAntigo) await apagarAssinatura(tokenAntigo, config.webhook_uri).catch(() => undefined);
}

async function travarConexao(
  admin: Admin,
  org: string,
  anterior: { id: string } | null,
  requestId: string,
): Promise<"ok" | "ocupada" | "erro"> {
  if (!anterior) {
    const { error } = await admin.from("tenant_integrations").insert({
      organization_id: org,
      provider: PROVEDOR_CALENDLY,
      oauth_access_token_encrypted: SEGREDO_APAGADO,
      webhook_secret_encrypted: SEGREDO_APAGADO,
      status: "connecting",
      status_reason: requestId,
    });
    if (!error) return "ok";
    return error.code === "23505" ? "ocupada" : "erro";
  }
  const velha = new Date(Date.now() - TRAVA_VELHA_MS).toISOString();
  const { data, error } = await admin
    .from("tenant_integrations")
    .update({ status: "connecting", status_reason: requestId })
    .eq("organization_id", org)
    .eq("id", anterior.id)
    .or(`status.neq.connecting,updated_at.lt.${velha}`)
    .select("id");
  if (error) return "erro";
  return ((data as unknown[] | null) ?? []).length > 0 ? "ok" : "ocupada";
}

export async function PATCH(req: NextRequest): Promise<Response> {
  const negado = await requireSupportWrite();
  if (negado) return negado;
  const requestId = randomUUID();
  const authz = await requireRole("manager", { requestId, resource: "calendly" });
  if (!authz.ok) return authz.response;
  const org = authz.org.orgId;
  const parsed = ajustarSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return fail("validation_failed", "Confira os campos.", 422, { requestId, details: parsed.error.flatten().fieldErrors });
  }
  const admin = createAdminClient();
  if (!(await recursoLigado(admin, org))) {
    return fail("forbidden", "Ligue o Calendly nesta empresa antes de ajustar.", 403, { requestId });
  }
  const { data: linha, error } = await lerIntegracao(admin, org);
  if (error) return fail("internal_error", "Não foi possível ler a integração.", 500, { requestId });
  const atual = linha && linha.status === "healthy" ? lerConfiguracaoDoCalendly(linha.store_metadata) : null;
  if (!linha || !atual) return fail("not_found", "O Calendly não está conectado.", 404, { requestId });
  const escolhas = await conferirEscolhas(admin, org, parsed.data, atual.owner_user_id);
  if (!escolhas.ok) return fail("validation_failed", escolhas.mensagem, 422, { requestId, details: { [escolhas.campo]: [escolhas.mensagem] } });
  const config: ConfiguracaoDoCalendly = {
    ...atual,
    event_type_id: parsed.data.event_type_id,
    owner_user_id: parsed.data.owner_user_id,
    etapa_ao_agendar_id: parsed.data.etapa_ao_agendar_id ?? null,
    etapa_ao_cancelar_id: parsed.data.etapa_ao_cancelar_id ?? null,
  };
  const { error: erroUpd } = await admin
    .from("tenant_integrations")
    .update({ store_metadata: config })
    .eq("organization_id", org)
    .eq("id", linha.id);
  if (erroUpd) return fail("internal_error", "Não foi possível salvar.", 500, { requestId });
  void audit({
    action: "calendly.updated",
    actorUserId: authz.user.id,
    organizationId: org,
    resourceType: "tenant_integration",
    resourceId: linha.id,
    requestId,
  });
  return ok(estadoPublico({ ...linha, store_metadata: config }, true), { requestId });
}

export async function DELETE(): Promise<Response> {
  const negado = await requireSupportWrite();
  if (negado) return negado;
  const requestId = randomUUID();
  const authz = await requireRole("manager", { requestId, resource: "calendly" });
  if (!authz.ok) return authz.response;
  const org = authz.org.orgId;
  const admin = createAdminClient();
  const { data: linha, error } = await lerIntegracao(admin, org);
  if (error) return fail("internal_error", "Não foi possível ler a integração.", 500, { requestId });
  if (!linha || linha.status === "disconnected") return ok(estadoPublico(null, await recursoLigado(admin, org)), { requestId });

  // Apagar a assinatura lá é cortesia: sem ela o Calendly continua mandando, e o
  // 404 desta casa (integração desconectada) faz ele desistir sozinho.
  const config = lerConfiguracaoDoCalendly(linha.store_metadata);
  let apagouLa = false;
  if (config?.webhook_uri && linha.oauth_access_token_encrypted) {
    const token = await decryptWebhookSecret(admin, String(linha.oauth_access_token_encrypted));
    if (token) {
      apagouLa = await apagarAssinatura(token, config.webhook_uri).then(
        () => true,
        () => false,
      );
    }
  }

  const { error: erroUpd } = await admin
    .from("tenant_integrations")
    .update({
      status: "disconnected",
      status_reason: "user_disconnected",
      oauth_access_token_encrypted: SEGREDO_APAGADO,
      webhook_secret_encrypted: SEGREDO_APAGADO,
      // Caminho novo: a URL que estava no Calendly deixa de existir.
      webhook_path_token: randomBytes(24).toString("hex"),
      webhook_subscriptions: {},
    })
    .eq("organization_id", org)
    .eq("id", linha.id);
  if (erroUpd) return fail("internal_error", "Não foi possível desconectar.", 500, { requestId });
  void audit({
    action: "calendly.disconnected",
    actorUserId: authz.user.id,
    organizationId: org,
    resourceType: "tenant_integration",
    resourceId: linha.id,
    requestId,
    metadata: { assinatura_apagada_no_calendly: apagouLa },
  });
  return ok(estadoPublico(null, await recursoLigado(admin, org)), { requestId });
}
