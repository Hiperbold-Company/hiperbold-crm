import { requireSupportWrite } from "@/lib/impersonate/support";
/**
 * POST /api/v1/channels/instancia/[id]/reconectar  — gera (ou renova) o QR Code, ou o código com o
 * número (`{ telefone }`), para RECONECTAR uma conexão que já existe e caiu.
 *
 * Não cria instância, não consome vaga do plano, não apaga nada: o QR é pedido na MESMA instância,
 * com o token dela guardado na linha. Se o número já voltou sozinho, a resposta já é `conectado`.
 * O estado (aguardando, expirado, conectado) é `POST .../reconectar/verificar`.
 *
 * Exige administrador ou gerente (o mesmo piso da tela de Conexões e do pareamento), ou a pessoa
 * DONA desta conexão ("Minha conexão", só número caído, `lib/channels/dona-da-conexao.ts`). A conexão é
 * procurada SEMPRE com o `organization_id` da sessão autenticada: o id de outra organização responde
 * 404, igual a um id que não existe. O QR só viaja nesta resposta; nunca vai para log nem audit.
 */
import { randomUUID } from "node:crypto";
import type { NextRequest, NextResponse } from "next/server";
import { z } from "zod";

import { fail, ok } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import { dentroDoLimiteDoPareamentoQr } from "@/lib/channels/pareamento-qr-limite";
import { FRASE_NUMERO_DIFERENTE, numeroDiferenteDoGravado, requirePapelOuDonaDaConexao, STATUS_CONECTADO } from "@/lib/channels/dona-da-conexao";
import { iniciarReconexao, respostaDaReconexao } from "@/lib/channels/reconexao";
import { urlDoWebhookDeCanal } from "@/lib/channels/url-do-webhook";
import { traduzir } from "@/lib/i18n/dicionario";
import { ipDoCliente } from "@/lib/http/ip-do-cliente";
import { createAdminClient } from "@/lib/supabase/admin";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const idSchema = z.string().uuid();
const corpoSchema = z.object({
  /** Opcional: com o número, o servidor devolve um código para digitar no celular em vez do QR. */
  telefone: z.string().trim().max(30).nullish(),
});

type Contexto = { params: Promise<{ id: string }> };

const FRASE_NUMERO_CONECTADO =
  "Este número já está conectado. A reconexão só vale para número desconectado.";

const FRASE_MUITAS_TENTATIVAS =
  "Muitas tentativas de conectar. Aguarde um pouco antes de gerar outro QR Code.";

export async function POST(req: NextRequest, { params }: Contexto): Promise<NextResponse> {
  const supportDenied = await requireSupportWrite();
  if (supportDenied) return supportDenied;

  const requestId = randomUUID();
  const idDoPath = (await params).id;
  // Gerente ou admin (o piso da tela de Conexões), OU a DONA desta conexão
  // ("Minha conexão"): o vínculo é conferido no banco, na organização da sessão.
  const authz = await requirePapelOuDonaDaConexao("manager", idDoPath, {
    requestId,
    resource: "channels_reconexao",
  });
  if (!authz.ok) return authz.response;
  const t = (texto: string) => traduzir(texto, authz.user.idioma);

  const id = idSchema.safeParse(idDoPath);
  if (!id.success) return fail("invalid_request", t("id da conexão inválido"), 422, { requestId });
  const sessaoId = id.data;
  const corpo = corpoSchema.safeParse(await req.json().catch(() => ({})));
  if (!corpo.success) return fail("invalid_request", t("Dados inválidos."), 422, { requestId });
  // Só é pedido de CÓDIGO quando há número válido (só dígitos). Sem dígitos = QR comum; dígitos fora do
  // tamanho seguem para a reconexão, que recusa com 422 sem contar na cota de códigos.
  const digitos = (corpo.data.telefone ?? "").replace(/\D/g, "");
  const telefone = digitos || null;
  const pedeCodigo = /^\d{10,15}$/.test(digitos);

  // A dona só reconecta número CAÍDO: no conectado, gerar QR derrubaria um número que funciona.
  if (authz.via === "dona" && authz.conexao.status === STATUS_CONECTADO) {
    return fail("connection_working", t(FRASE_NUMERO_CONECTADO), 409, { requestId });
  }
  // O código pareia o aparelho do número digitado: a dona não troca o número da conexão.
  if (authz.via === "dona" && pedeCodigo && numeroDiferenteDoGravado(authz.conexao.phone_number, telefone)) {
    return fail("connection_number_mismatch", t(FRASE_NUMERO_DIFERENTE), 409, { requestId });
  }
  // A cota da dona é por CONEXÃO: uma atendente não gasta a das colegas (nem a do admin).
  const chaveDoLimite = authz.via === "dona" ? `${authz.org.orgId}:${sessaoId}` : authz.org.orgId;

  if (!(await dentroDoLimiteDoPareamentoQr("reconectar", chaveDoLimite))) {
    return fail("rate_limited", t(FRASE_MUITAS_TENTATIVAS), 429, {
      requestId,
      headers: { "Retry-After": "3600" },
    });
  }
  if (pedeCodigo && !(await dentroDoLimiteDoPareamentoQr("reconectar_codigo", chaveDoLimite))) {
    return fail("rate_limited", t("Já foram pedidos códigos demais. Leia o QR Code ou tente mais tarde."), 429, {
      requestId,
      headers: { "Retry-After": "3600" },
    });
  }

  const r = await iniciarReconexao(createAdminClient(), {
    organizationId: authz.org.orgId,
    id: sessaoId,
    // O `+` digitado vai junto: é ele que diz que o número está completo, com o código do país.
    telefone: telefone && corpo.data.telefone?.startsWith("+") ? `+${telefone}` : telefone,
    urlDoWebhook: urlDoWebhookDeCanal(),
    // A dona não troca o número da conexão (admin e gerente trocam).
    manterNumero: authz.via === "dona",
  });
  if ("ok" in r) {
    if (r.codigo === "connection_number_mismatch") {
      void audit({
        action: "channel.owner_number_mismatch",
        actorUserId: authz.user.id,
        organizationId: authz.org.orgId,
        resourceType: "channel_session",
        resourceId: sessaoId,
        requestId,
        ip: ipDoCliente(req.headers),
        userAgent: req.headers.get("user-agent") ?? null,
        // Nunca os números: só o fato.
        metadata: { acesso: authz.via },
      });
    }
    return fail(r.codigo, t(r.reason), r.status, { requestId });
  }

  const base = {
    actorUserId: authz.user.id,
    organizationId: authz.org.orgId,
    resourceType: "channel_session",
    resourceId: sessaoId,
    requestId,
    ip: ipDoCliente(req.headers),
    userAgent: req.headers.get("user-agent") ?? null,
  };
  if (r.estado === "conectado") {
    if (r.concluiuAgora) {
      void audit({
        ...base,
        action: "channel.connected",
        // Nunca o número, o QR nem o token.
        metadata: { via: "reconexao", acesso: authz.via, webhook_registrado: r.webhook.registrado, numero_mudou: r.numeroMudou },
      });
    }
  } else {
    void audit({
      ...base,
      action: "channel.reconnect_started",
      // Nunca o QR, o código, o número nem o token.
      metadata: { via: "reconexao", acesso: authz.via, com_codigo: pedeCodigo },
    });
  }

  return ok(respostaDaReconexao(r), { requestId });
}
