/**
 * A nova tentativa própria do cancelamento na Stripe que o estorno total pediu (D-086).
 *
 * O corte do estorno total (reembolso total ou disputa perdida) grava no contrato o pedido de cancelamento
 * (`stripe_cancelamento_pedido_em`) e o webhook chama `DELETE /subscriptions/{id}`. Se essa chamada falhou, a
 * rota pede a reentrega à Stripe, e a reentrega do MESMO evento devolve o pedido. Esta rodada não depende da
 * reentrega: pega os contratos `cancelada` com o pedido pendente e a assinatura ainda sem encerramento
 * (`fn_billing_stripe_cancelamentos_pendentes`, só do modo da chave), relê a assinatura (já `canceled` ou
 * `incomplete_expired` = feito), confere logo antes do DELETE que o pedido segue de pé (um `invoice.paid` aplicado
 * no meio limpa o pedido: o cliente pagou de novo), cancela, e fecha no banco
 * (`fn_billing_stripe_marcar_cancelamento_feito`, que grava o encerramento como o `customer.subscription.deleted`).
 *
 * Tudo por injeção (molde de `lib/billing/asaas/conciliar.ts`): nenhuma chamada real à Stripe sai daqui em
 * teste. Erro ao ler ou cancelar conta como falha e fica para a próxima rodada; nunca como feito.
 */
import type { AssinaturaDaStripe } from "./cliente";
import type { ModoDaChaveStripe } from "@/lib/stripe/comum";

export interface CancelamentoPendente {
  organizationId: string;
  assinatura: string;
}

export type DesfechoDoFechamento = "marcado" | "ja_encerrada" | "sem_pedido" | "nao_confere";

export interface DbConciliarStripe {
  /** `fn_billing_stripe_cancelamentos_pendentes(modo, limite)`. Lança em erro de banco. */
  listarCancelamentosPendentes(modo: ModoDaChaveStripe, limite: number): Promise<CancelamentoPendente[]>;
  /** Relê o contrato: a assinatura ainda é esta, o pedido segue pendente e não há encerramento. Lança em erro. */
  pedidoSegue(organizationId: string, assinatura: string): Promise<boolean>;
  /** `fn_billing_stripe_marcar_cancelamento_feito(org, assinatura)`. Lança em erro de banco. */
  marcarCancelamentoFeito(organizationId: string, assinatura: string): Promise<DesfechoDoFechamento>;
}

export interface DepsConciliarStripe {
  modo: ModoDaChaveStripe;
  db: DbConciliarStripe;
  lerAssinatura: (id: string) => Promise<AssinaturaDaStripe>;
  cancelarAssinatura: (id: string) => Promise<void>;
  /** O rastro do cancelamento concluído por esta rodada (a rota grava como `billing.stripe_corte_por_estorno`). */
  auditar: (entrada: { organizationId: string; metadata: Record<string, unknown> }) => Promise<void>;
  /** Sentry/log de quem opera; nunca lança. */
  alarmar: (codigo: string, extra: Record<string, unknown>) => void;
  limite?: number;
  /**
   * Orçamento de tempo da rodada: esgotado, não começa contrato novo (o resto fica para a próxima). A rodada divide
   * os 120 s do agendamento com o passo do Asaas, que vem depois; uma Stripe lenta não pode comer a janela dele.
   */
  orcamentoMs?: number;
  /** Relógio (testes). */
  agora?: () => number;
}

export interface ResumoConciliarStripe {
  analisados: number;
  /** DELETE feito por esta rodada e fechado no banco. */
  cancelados: number;
  /** A assinatura já estava encerrada na Stripe; só fechado no banco. */
  jaEncerrados: number;
  /** O pedido sumiu antes do DELETE (pagamento novo) ou o contrato já não confere: nada feito. */
  semPedido: number;
  falhas: number;
  /** O orçamento de tempo acabou antes da lista. */
  cortadoPeloTempo: boolean;
}

export const LIMITE_PADRAO_DA_CONCILIACAO_STRIPE = 50;
export const ORCAMENTO_PADRAO_DA_CONCILIACAO_STRIPE_MS = 40_000;

/** Status em que a assinatura já não cobra: o cancelamento pedido está cumprido. */
const ASSINATURA_ENCERRADA = ["canceled", "incomplete_expired"];
const FORMATO_DA_ASSINATURA = /^sub_[A-Za-z0-9]{1,128}$/;

async function encerradaNaStripe(deps: DepsConciliarStripe, assinatura: string): Promise<boolean> {
  const relida = await deps.lerAssinatura(assinatura);
  return ASSINATURA_ENCERRADA.includes(relida.status);
}

export async function conciliarCancelamentosStripe(deps: DepsConciliarStripe): Promise<ResumoConciliarStripe> {
  const resumo: ResumoConciliarStripe = { analisados: 0, cancelados: 0, jaEncerrados: 0, semPedido: 0, falhas: 0, cortadoPeloTempo: false };
  const agora = deps.agora ?? Date.now;
  const prazo = agora() + (deps.orcamentoMs ?? ORCAMENTO_PADRAO_DA_CONCILIACAO_STRIPE_MS);

  let pendentes: CancelamentoPendente[];
  try {
    pendentes = await deps.db.listarCancelamentosPendentes(deps.modo, deps.limite ?? LIMITE_PADRAO_DA_CONCILIACAO_STRIPE);
  } catch {
    deps.alarmar("stripe_conciliar_listar_falhou", {});
    resumo.falhas++;
    return resumo;
  }

  for (const p of pendentes) {
    if (agora() >= prazo) {
      resumo.cortadoPeloTempo = true;
      break;
    }
    resumo.analisados++;
    const extra = { organization_id: p.organizationId };
    if (!FORMATO_DA_ASSINATURA.test(p.assinatura)) {
      deps.alarmar("stripe_conciliar_assinatura_invalida", extra);
      resumo.falhas++;
      continue;
    }

    let jaEncerrada: boolean;
    try {
      jaEncerrada = await encerradaNaStripe(deps, p.assinatura);
    } catch {
      // 404, chave de outro modo, rede: não se sabe o estado, então não é feito.
      deps.alarmar("stripe_conciliar_ler_assinatura_falhou", extra);
      resumo.falhas++;
      continue;
    }

    if (!jaEncerrada) {
      try {
        if (!(await deps.db.pedidoSegue(p.organizationId, p.assinatura))) {
          resumo.semPedido++;
          continue;
        }
      } catch {
        deps.alarmar("stripe_conciliar_reler_contrato_falhou", extra);
        resumo.falhas++;
        continue;
      }
      try {
        await deps.cancelarAssinatura(p.assinatura);
      } catch {
        let cumprido = false;
        try {
          cumprido = await encerradaNaStripe(deps, p.assinatura);
        } catch {
          cumprido = false;
        }
        if (!cumprido) {
          deps.alarmar("stripe_conciliar_cancelamento_falhou", extra);
          resumo.falhas++;
          continue;
        }
        jaEncerrada = true;
      }
    }

    let fechamento: DesfechoDoFechamento;
    try {
      fechamento = await deps.db.marcarCancelamentoFeito(p.organizationId, p.assinatura);
    } catch {
      deps.alarmar("stripe_conciliar_fechar_falhou", extra);
      resumo.falhas++;
      continue;
    }

    if (fechamento === "marcado") {
      if (jaEncerrada) resumo.jaEncerrados++;
      else resumo.cancelados++;
      await deps.auditar({
        organizationId: p.organizationId,
        metadata: { origem: "conciliacao", cancelamento_na_stripe: "feito", assinatura_ja_encerrada_na_stripe: jaEncerrada },
      });
    } else if (fechamento === "ja_encerrada") {
      // O customer.subscription.deleted chegou no meio: a Stripe já fechou.
      resumo.jaEncerrados++;
    } else {
      // Cancelado na Stripe, mas o contrato mudou no meio (pagamento novo ou outra assinatura): alguém confere.
      if (!jaEncerrada) deps.alarmar("stripe_conciliar_contrato_mudou_depois_do_cancelamento", { ...extra, fechamento });
      resumo.semPedido++;
    }
  }

  return resumo;
}
