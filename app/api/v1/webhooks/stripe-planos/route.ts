/**
 * POST /api/v1/webhooks/stripe-planos: webhook da Stripe dos PLANOS da
 * Hiperbold (empresas dos EUA, D-253, migration 1130). Não é o da cobrança do
 * revendedor (`/api/v1/webhooks/cobranca/stripe`).
 *
 * Mora em `webhooks/` (e não em `billing/stripe/webhook`) porque esse prefixo
 * já é público no proxy (`lib/auth/public-paths.ts`: o proxy só reconhece
 * cookie, e a Stripe não manda cookie) e é a exceção de máquina do gate de
 * acompanhamento de suporte. Quem autentica é a assinatura do corpo.
 *
 * Ordem: segredo configurado → teto do corpo → assinatura (tempo constante,
 * janela de 300 s) → relê a assinatura na Stripe → aplica com recibo na mesma
 * transação. Responde 2xx só depois de aplicar (ou de reconhecer o repetido);
 * falha de leitura ou de banco é 500 e a Stripe reentrega. Nenhuma resposta
 * ou log ecoa corpo, cabeçalho ou chave.
 */
import { randomUUID } from "node:crypto";

import type { NextRequest } from "next/server";

import { fail, ok } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import { avisarPagamentoEmExclusao, recusadoPorExclusao } from "@/lib/billing/alarme-pagamento-em-exclusao";
import { criarClienteStripePlanos } from "@/lib/billing/stripe/cliente";
import { modoDaStripePlanos } from "@/lib/billing/stripe/config";
import {
  avisarDesfecho,
  eventoVerificado,
  processarEventoStripe,
  reentregaPedida,
  type AvisosDoDesfecho,
  type DadosDoEvento,
  type DesfechoDoEvento,
} from "@/lib/billing/stripe/webhook";
import { criarAvisosDeCobrancaStripeSobre } from "@/lib/email/conta-e-cobranca/gatilhos-de-cobranca-stripe";
import { env } from "@/lib/env";
import { lerCorpoComLimite } from "@/lib/http/corpo-com-limite";
import { logger } from "@/lib/logger";
import { createAdminClient } from "@/lib/supabase/admin";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const TETO_DO_CORPO = 256 * 1024;

export async function POST(req: NextRequest): Promise<Response> {
  const requestId = randomUUID();
  const segredo = env.STRIPE_PLANOS_WEBHOOK_SECRET.trim();
  const chave = env.STRIPE_PLANOS_SECRET_KEY.trim();
  const modo = modoDaStripePlanos();
  // Sem segredo ou sem chave, nada se autentica nem se relê: falha fechada.
  if (!segredo.startsWith("whsec_") || modo === null) {
    logger.error("stripe_planos_webhook_sem_configuracao", { requestId });
    return fail("upstream_unavailable", "Webhook não configurado.", 503, { requestId });
  }

  if (Number(req.headers.get("content-length") ?? "0") > TETO_DO_CORPO) {
    return fail("payload_too_large", "Aviso grande demais.", 413, { requestId });
  }
  const corpo = await lerCorpoComLimite(req.body, TETO_DO_CORPO);
  if (!corpo.ok) return fail("payload_too_large", "Aviso grande demais.", 413, { requestId });

  const evento = eventoVerificado(corpo.texto, req.headers.get("stripe-signature"), segredo, new Date());
  if (!evento) {
    logger.warn("stripe_planos_webhook_recusado", { requestId });
    return fail("unauthorized", "Assinatura inválida.", 401, { requestId });
  }

  const admin = createAdminClient();
  const cliente = criarClienteStripePlanos({ chave });
  try {
    const r = await processarEventoStripe(
      {
        modo,
        lerAssinatura: (id) => cliente.lerAssinatura(id),
        lerCobranca: (id) => cliente.lerCobranca(id),
        faturaDoPagamento: (pi) => cliente.faturaDoPagamento(pi),
        cancelarAssinatura: (id) => cliente.cancelarAssinatura(id),
        // Os e-mails de cobrança (plano confirmado, recibo, pagamento não aprovado, cancelamento, estorno) só
        // ENFILEIRAM depois do evento aplicado; a unicidade de `billing_emails_enviados` segura a reentrega.
        avisosDeCobranca: criarAvisosDeCobrancaStripeSobre(admin),
        aplicar: async (eventId: string, tipo: string, m, dados: DadosDoEvento) => {
          const { data, error } = await admin.rpc("fn_billing_stripe_aplicar_evento", {
            p_event_id: eventId,
            p_tipo: tipo,
            p_modo: m,
            p_dados: dados,
          });
          if (error) {
            // A recusa desfez o recibo junto: o aviso ao admin é gravado aqui, e a Stripe reentrega como em qualquer erro.
            if (recusadoPorExclusao(error.message)) {
              await avisarPagamentoEmExclusao(admin, { gateway: "stripe", modo: m, cliente: dados.customer ?? null, pagamentoId: dados.invoice_id ?? null }, eventId);
            }
            throw new Error(`fn_billing_stripe_aplicar_evento: ${error.code ?? ""}`);
          }
          return data as DesfechoDoEvento;
        },
      },
      evento,
    );

    logger.info("stripe_planos_webhook_aplicado", {
      requestId,
      tipo: evento.tipo,
      event_id: evento.id,
      resultado: r.resultado,
      alarme: r.alarme ?? null,
      motivo: r.motivo ?? null,
      corte: r.corte ?? null,
      cancelamento: r.cancelamento ?? null,
    });
    if (r.alarme) {
      logger.warn("stripe_planos_webhook_alarme", { requestId, tipo: evento.tipo, event_id: evento.id, alarme: r.alarme });
    }
    await avisarDesfecho(avisosDoWebhook(requestId), evento, r);
    // Sem 2xx: a Stripe reentrega (chave corrigida, o pagamento da fatura já gravado, ou o cancelamento na Stripe pendente).
    const reentrega = reentregaPedida(r);
    if (reentrega) return fail(reentrega.code, reentrega.mensagem, reentrega.status, { requestId });
    return ok({ recebido: true, resultado: r.resultado }, { requestId });
  } catch (err) {
    logger.error("stripe_planos_webhook_falhou", {
      requestId,
      tipo: evento.tipo,
      event_id: evento.id,
      erro: (err instanceof Error ? err.name + ":" + err.message : "desconhecido").slice(0, 120),
    });
    return fail("internal_error", "Não foi possível aplicar o aviso agora.", 500, { requestId });
  }
}

/** Sentry (import dinâmico, padrão de `lib/catalogo/moeda-da-org.ts`) e auditoria, nunca só log. */
function avisosDoWebhook(requestId: string): AvisosDoDesfecho {
  return {
    capturar: (mensagem, contexto) => {
      void import("@sentry/nextjs")
        .then((Sentry) => {
          Sentry.captureMessage(mensagem, { ...contexto, extra: { ...contexto.extra, request_id: requestId } });
        })
        .catch(() => {
          /* sem Sentry configurado: o logger.error e a auditoria são o que resta */
        });
    },
    auditar: async ({ action, organizationId, metadata }) => {
      await audit({
        action,
        actorUserId: null,
        organizationId,
        resourceType: "organization",
        resourceId: organizationId,
        metadata,
        requestId,
      });
    },
  };
}
