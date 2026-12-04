/**
 * A nova tentativa própria do cancelamento na Stripe que o estorno total pediu (D-086).
 *
 * O corte do estorno total (reembolso total ou disputa perdida) grava no contrato o pedido de cancelamento
 * (`stripe_cancelamento_pedido_em`) e o webhook chama `DELETE /subscriptions/{id}`. Se essa chamada falhou, a
 * rota pede a reentrega à Stripe, e a reentrega do MESMO evento devolve o pedido. Esta rodada não depende da
 * reentrega: pega os contratos com o pedido pendente e a assinatura ainda sem encerramento, em qualquer status (o
 * corte que falhou e o período encurtado deixam o contrato `ativa`), só do modo da chave
 * (`fn_billing_stripe_cancelamentos_pendentes`, fila pela última tentativa que falhou, nulos primeiro), relê a
 * assinatura (já `canceled` ou `incomplete_expired` = feito), confere logo antes do DELETE que o pedido segue de pé
 * (um `invoice.paid` aplicado no meio limpa o pedido: o cliente pagou de novo), cancela, e fecha no banco
 * (`fn_billing_stripe_marcar_cancelamento_feito`, que grava o encerramento como o `customer.subscription.deleted`).
 *
 * TEMPO: a rodada divide os 120 s do agendamento com o passo do Asaas, que vem depois. Antes de CADA chamada à
 * Stripe (ler, DELETE, reler) confere o prazo, e a chamada leva o tempo que resta como limite, numa tentativa só:
 * a rodada nunca passa do orçamento dela. Chamada cortada pelo prazo não conta como falha do contrato.
 *
 * FALHA: erro ao ler ou cancelar conta como falha, nunca como feito, e fica gravado no contrato
 * (`fn_billing_stripe_registrar_falha_de_cancelamento`): a fila anda, e o alarme sai uma vez só, na falha que
 * completa `FALHAS_PARA_ALARMAR` seguidas. A rodada continua tentando nas seguintes.
 *
 * Tudo por injeção (molde de `lib/billing/asaas/conciliar.ts`): nenhuma chamada real à Stripe sai daqui em teste.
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
  /** `fn_billing_stripe_registrar_falha_de_cancelamento(org, assinatura)`: as falhas seguidas. Lança em erro. */
  registrarFalha(organizationId: string, assinatura: string): Promise<number>;
}

export interface DepsConciliarStripe {
  modo: ModoDaChaveStripe;
  db: DbConciliarStripe;
  /** Relê a assinatura com o limite de tempo dado, numa tentativa só. */
  lerAssinatura: (id: string, tempoLimiteMs: number) => Promise<AssinaturaDaStripe>;
  /** `DELETE /subscriptions/{id}` com o limite de tempo dado, numa tentativa só. */
  cancelarAssinatura: (id: string, tempoLimiteMs: number) => Promise<void>;
  /** O rastro do cancelamento concluído por esta rodada (a rota grava como `billing.stripe_corte_por_estorno`). */
  auditar: (entrada: { organizationId: string; metadata: Record<string, unknown> }) => Promise<void>;
  /** Sentry/log de quem opera; nunca lança. */
  alarmar: (codigo: string, extra: Record<string, unknown>) => void;
  limite?: number;
  /** Orçamento de tempo da rodada inteira. */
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
/** Menos que isto de prazo não começa chamada à Stripe: ela seria cortada antes de responder. */
export const TEMPO_MINIMO_DA_CHAMADA_MS = 1_000;
/** Falhas seguidas do mesmo contrato até o alarme (uma vez só, na que completa a série). */
export const FALHAS_PARA_ALARMAR = 3;

/** Status em que a assinatura já não cobra: o cancelamento pedido está cumprido. */
const ASSINATURA_ENCERRADA = ["canceled", "incomplete_expired"];
const FORMATO_DA_ASSINATURA = /^sub_[A-Za-z0-9]{1,128}$/;

/** O prazo acabou: a chamada não começa (ou foi cortada por ele). */
class SemTempo extends Error {}

export async function conciliarCancelamentosStripe(deps: DepsConciliarStripe): Promise<ResumoConciliarStripe> {
  const resumo: ResumoConciliarStripe = {
    analisados: 0,
    cancelados: 0,
    jaEncerrados: 0,
    semPedido: 0,
    falhas: 0,
    cortadoPeloTempo: false,
  };
  const agora = deps.agora ?? Date.now;
  const prazo = agora() + (deps.orcamentoMs ?? ORCAMENTO_PADRAO_DA_CONCILIACAO_STRIPE_MS);

  /** O tempo que resta para UMA chamada, ou SemTempo. */
  const restante = (): number => {
    const r = prazo - agora();
    if (r < TEMPO_MINIMO_DA_CHAMADA_MS) throw new SemTempo();
    return r;
  };
  /** Chamada à Stripe dentro do prazo: falha depois do prazo vira SemTempo (não é culpa do contrato). */
  async function naStripe<T>(chamada: (tempoLimiteMs: number) => Promise<T>): Promise<T> {
    const limite = restante();
    try {
      return await chamada(limite);
    } catch (err) {
      if (agora() >= prazo) throw new SemTempo();
      throw err;
    }
  }
  const encerradaNaStripe = async (assinatura: string): Promise<boolean> =>
    ASSINATURA_ENCERRADA.includes((await naStripe((t) => deps.lerAssinatura(assinatura, t))).status);

  async function falhou(p: CancelamentoPendente, codigo: string): Promise<void> {
    resumo.falhas++;
    let seguidas = 0;
    try {
      seguidas = await deps.db.registrarFalha(p.organizationId, p.assinatura);
    } catch {
      deps.alarmar("stripe_conciliar_registrar_falha_falhou", { organization_id: p.organizationId });
      return;
    }
    if (seguidas === FALHAS_PARA_ALARMAR) {
      deps.alarmar(codigo, { organization_id: p.organizationId, falhas_seguidas: seguidas });
    }
  }

  let pendentes: CancelamentoPendente[];
  try {
    pendentes = await deps.db.listarCancelamentosPendentes(deps.modo, deps.limite ?? LIMITE_PADRAO_DA_CONCILIACAO_STRIPE);
  } catch {
    deps.alarmar("stripe_conciliar_listar_falhou", {});
    resumo.falhas++;
    return resumo;
  }

  for (const p of pendentes) {
    const extra = { organization_id: p.organizationId };
    try {
      restante();
    } catch {
      resumo.cortadoPeloTempo = true;
      break;
    }
    resumo.analisados++;
    if (!FORMATO_DA_ASSINATURA.test(p.assinatura)) {
      deps.alarmar("stripe_conciliar_assinatura_invalida", extra);
      resumo.falhas++;
      continue;
    }

    try {
      let jaEncerrada: boolean;
      try {
        jaEncerrada = await encerradaNaStripe(p.assinatura);
      } catch (err) {
        if (err instanceof SemTempo) throw err;
        // 404, chave de outro modo, rede: não se sabe o estado, então não é feito.
        await falhou(p, "stripe_conciliar_ler_assinatura_falhou");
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
          await naStripe((t) => deps.cancelarAssinatura(p.assinatura, t));
        } catch (err) {
          if (err instanceof SemTempo) throw err;
          let cumprido = false;
          try {
            cumprido = await encerradaNaStripe(p.assinatura);
          } catch (erroDaRelida) {
            if (erroDaRelida instanceof SemTempo) throw erroDaRelida;
            cumprido = false;
          }
          if (!cumprido) {
            await falhou(p, "stripe_conciliar_cancelamento_falhou");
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
    } catch (err) {
      if (!(err instanceof SemTempo)) throw err;
      resumo.cortadoPeloTempo = true;
      break;
    }
  }

  return resumo;
}
