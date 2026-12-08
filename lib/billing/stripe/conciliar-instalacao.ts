import "server-only";

/**
 * A conciliação dos cancelamentos pendentes da Stripe (`conciliar.ts`) montada com o banco, o cliente da Stripe
 * e a auditoria reais. Chamada pela rota da conciliação diária de billing (`/api/v1/cron/conciliar-asaas`), num
 * passo próprio: sem a chave da Stripe dos planos devolve `habilitado: false` sem tocar banco nem rede, e NUNCA
 * lança (a falha vira contagem e log, e o passo do Asaas segue igual).
 */
import { audit } from "@/lib/audit";
import { logger } from "@/lib/logger";
import { createAdminClient } from "@/lib/supabase/admin";

import { criarClienteStripePlanos } from "./cliente";
import { conciliarCancelamentosStripe, type DbConciliarStripe, type DesfechoDoFechamento, type ResumoConciliarStripe } from "./conciliar";
import { configDaChaveStripePlanos } from "./config";

export type ResultadoDaConciliacaoStripe = { habilitado: false } | ({ habilitado: true } & ResumoConciliarStripe);

const DESFECHOS: readonly DesfechoDoFechamento[] = ["marcado", "ja_encerrada", "sem_pedido", "nao_confere"];

export function criarDbConciliarStripeSobre(admin: ReturnType<typeof createAdminClient>): DbConciliarStripe {
  return {
    async listarCancelamentosPendentes(modo, limite) {
      const { data, error } = await admin.rpc("fn_billing_stripe_cancelamentos_pendentes", { p_modo: modo, p_limite: limite });
      if (error) throw new Error(`fn_billing_stripe_cancelamentos_pendentes: ${error.code ?? ""}`);
      return ((data ?? []) as Array<{ organization_id: string; stripe_subscription_id: string }>).map((l) => ({
        organizationId: l.organization_id,
        assinatura: l.stripe_subscription_id,
      }));
    },
    async pedidoSegue(organizationId, assinatura) {
      const { data, error } = await admin
        .from("billing_contracts")
        .select("stripe_subscription_id, stripe_cancelamento_pedido_em, stripe_assinatura_encerrada_em")
        .eq("organization_id", organizationId)
        .maybeSingle();
      if (error) throw new Error(`billing_contracts: ${error.code ?? ""}`);
      return (
        data !== null &&
        data.stripe_subscription_id === assinatura &&
        data.stripe_cancelamento_pedido_em !== null &&
        data.stripe_assinatura_encerrada_em === null
      );
    },
    async momentoDoPedido(organizationId, assinatura) {
      const { data, error } = await admin
        .from("billing_contracts")
        .select("stripe_subscription_id, stripe_cancelamento_pedido_em, stripe_assinatura_encerrada_em")
        .eq("organization_id", organizationId)
        .maybeSingle();
      if (error) throw new Error(`billing_contracts: ${error.code ?? ""}`);
      if (data === null || data.stripe_subscription_id !== assinatura || data.stripe_assinatura_encerrada_em !== null) return null;
      if (data.stripe_cancelamento_pedido_em === null) return null;
      const ms = Date.parse(data.stripe_cancelamento_pedido_em);
      if (!Number.isFinite(ms)) throw new Error("billing_contracts: stripe_cancelamento_pedido_em ilegível");
      return ms;
    },
    async registrarFalha(organizationId, assinatura) {
      const { data, error } = await admin.rpc("fn_billing_stripe_registrar_falha_de_cancelamento", { p_org: organizationId, p_sub: assinatura });
      if (error) throw new Error(`fn_billing_stripe_registrar_falha_de_cancelamento: ${error.code ?? ""}`);
      return typeof data === "number" ? data : 0;
    },
    async marcarCancelamentoFeito(organizationId, assinatura) {
      const { data, error } = await admin.rpc("fn_billing_stripe_marcar_cancelamento_feito", { p_org: organizationId, p_sub: assinatura });
      if (error) throw new Error(`fn_billing_stripe_marcar_cancelamento_feito: ${error.code ?? ""}`);
      if (!DESFECHOS.includes(data as DesfechoDoFechamento)) throw new Error("fn_billing_stripe_marcar_cancelamento_feito: desfecho desconhecido");
      return data as DesfechoDoFechamento;
    },
  };
}

export async function conciliarCancelamentosStripeDaInstalacao(requestId: string): Promise<ResultadoDaConciliacaoStripe> {
  try {
    const config = configDaChaveStripePlanos();
    if (!config.habilitado) return { habilitado: false };
    const admin = createAdminClient();
    const cliente = criarClienteStripePlanos({ chave: config.chave });
    const resumo = await conciliarCancelamentosStripe({
      modo: config.modo,
      db: criarDbConciliarStripeSobre(admin),
      // Uma tentativa só, com o menor entre o tempo que resta no orçamento da rodada e o teto por chamada
      // (TETO_DA_CHAMADA_STRIPE_MS); o webhook segue com os padrões do cliente.
      lerAssinatura: (id, tempoLimiteMs) => cliente.lerAssinatura(id, { tempoLimiteMs, tentativas: 1 }),
      cancelarAssinatura: (id, tempoLimiteMs) => cliente.cancelarAssinatura(id, { tempoLimiteMs, tentativas: 1 }),
      auditar: async ({ organizationId, metadata }) => {
        await audit({
          action: "billing.stripe_corte_por_estorno",
          actorUserId: null,
          organizationId,
          bypassedRls: true,
          resourceType: "organization",
          resourceId: organizationId,
          metadata,
          requestId,
        });
      },
      alarmar: (codigo, extra) => {
        logger.error(codigo, { ...extra, requestId });
        void import("@sentry/nextjs")
          .then((Sentry) => {
            Sentry.captureMessage(`[stripe-planos] ${codigo}`, {
              level: "error",
              tags: { subsystem: "billing", provedor: "stripe", motivo: codigo },
              extra: { ...extra, request_id: requestId },
            });
          })
          .catch(() => {
            /* sem Sentry configurado: o logger.error é o que resta */
          });
      },
    });
    return { habilitado: true, ...resumo };
  } catch (err) {
    logger.error("stripe_conciliar_falhou", { requestId, erro: (err instanceof Error ? err.name : "desconhecido").slice(0, 60) });
    return { habilitado: true, analisados: 0, cancelados: 0, jaEncerrados: 0, semPedido: 0, falhas: 1, cortadoPeloTempo: false };
  }
}
