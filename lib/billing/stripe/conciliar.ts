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
 * (um `invoice.paid` aplicado no meio limpa o pedido: o cliente pagou de novo) e que o período atual da assinatura
 * não começou DEPOIS do pedido (renovação cobrada depois dele: não cancela, alarma), cancela, e fecha no banco
 * (`fn_billing_stripe_marcar_cancelamento_feito`, que grava o encerramento como o `customer.subscription.deleted`).
 *
 * TEMPO: a rodada divide os 120 s do agendamento com o passo do Asaas, que vem depois. Antes de CADA chamada à
 * Stripe (ler, DELETE, reler) confere o prazo, e a chamada leva como limite o menor entre o tempo que resta e
 * `TETO_DA_CHAMADA_STRIPE_MS`, numa tentativa só: a rodada nunca passa do orçamento dela, e uma Stripe lenta não
 * gasta o orçamento inteiro no primeiro contrato. A chamada que estoura o teto é falha registrada do contrato (vai
 * para o fim da fila); só a cortada pelo orçamento GLOBAL não conta como falha.
 *
 * FALHA: erro ao ler ou cancelar conta como falha, nunca como feito, e fica gravado no contrato
 * (`fn_billing_stripe_registrar_falha_de_cancelamento`): a fila anda, e o alarme sai na falha que completa
 * `FALHAS_PARA_ALARMAR` seguidas (seja qual for o código de cada uma) e, depois dela, a cada
 * `LEMBRETE_A_CADA_FALHAS` seguidas (um lembrete por semana, já que a rodada é diária). Assinatura fora do formato,
 * erro do banco ao reler ou fechar o contrato e a renovação depois do pedido alarmam em TODA rodada em que aparecem
 * (no máximo uma vez por dia por contrato): calar um deles no meio da série esconderia dinheiro cobrado depois do
 * estorno. Ficam gravados como as outras. A rodada continua tentando nas seguintes.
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
  /**
   * `stripe_cancelamento_pedido_em` (epoch em ms) com as mesmas condições de `pedidoSegue`; `null` quando o pedido já
   * não segue. Lança em erro de banco.
   */
  momentoDoPedido(organizationId: string, assinatura: string): Promise<number | null>;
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
/** Teto de UMA chamada à Stripe: a que estoura é falha do contrato, e a fila segue com o orçamento que sobra. */
export const TETO_DA_CHAMADA_STRIPE_MS = 15_000;
/** Falhas seguidas do mesmo contrato até o alarme (na que completa a série, seja qual for o código). */
export const FALHAS_PARA_ALARMAR = 3;
/** Depois de `FALHAS_PARA_ALARMAR`, o alarme volta a cada tantas falhas seguidas: um lembrete por semana. */
export const LEMBRETE_A_CADA_FALHAS = 7;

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

  /** O tempo que resta no orçamento da rodada, ou SemTempo. */
  const restante = (): number => {
    const r = prazo - agora();
    if (r < TEMPO_MINIMO_DA_CHAMADA_MS) throw new SemTempo();
    return r;
  };
  /**
   * Chamada à Stripe com o limite de min(restante, teto). Falha depois do prazo GLOBAL vira SemTempo (não é culpa do
   * contrato); a que estourou só o teto propaga e é registrada como falha.
   */
  async function naStripe<T>(chamada: (tempoLimiteMs: number) => Promise<T>): Promise<T> {
    const limite = Math.min(restante(), TETO_DA_CHAMADA_STRIPE_MS);
    try {
      return await chamada(limite);
    } catch (err) {
      if (agora() >= prazo) throw new SemTempo();
      throw err;
    }
  }
  const lerNaStripe = (assinatura: string): Promise<AssinaturaDaStripe> => naStripe((t) => deps.lerAssinatura(assinatura, t));
  const encerrada = (a: AssinaturaDaStripe): boolean => ASSINATURA_ENCERRADA.includes(a.status);

  /**
   * Conta e grava a falha no contrato (a fila anda), e só então decide o alarme pelas falhas seguidas: sai na que
   * completa `FALHAS_PARA_ALARMAR` (seja qual for o código das anteriores: série misturada também alarma), e depois a
   * cada `LEMBRETE_A_CADA_FALHAS`; com `alarmeNaHora`, sai sempre, com o extra dado (em qualquer posição da série). Se gravar a falha
   * falhou, não há contagem: alarma isso e, com `alarmeNaHora`, alarma o código também, para não perdê-lo.
   */
  async function falhou(p: CancelamentoPendente, codigo: string, alarmeNaHora?: Record<string, unknown>): Promise<void> {
    resumo.falhas++;
    let seguidas: number;
    try {
      seguidas = await deps.db.registrarFalha(p.organizationId, p.assinatura);
    } catch {
      deps.alarmar("stripe_conciliar_registrar_falha_falhou", { organization_id: p.organizationId });
      if (alarmeNaHora) deps.alarmar(codigo, alarmeNaHora);
      return;
    }
    const alarma =
      alarmeNaHora !== undefined ||
      seguidas === FALHAS_PARA_ALARMAR ||
      (seguidas > FALHAS_PARA_ALARMAR && seguidas % LEMBRETE_A_CADA_FALHAS === 0);
    if (alarma) {
      deps.alarmar(codigo, { ...(alarmeNaHora ?? {}), organization_id: p.organizationId, falhas_seguidas: seguidas });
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
      await falhou(p, "stripe_conciliar_assinatura_invalida", extra);
      continue;
    }

    try {
      let jaEncerrada: boolean;
      let relida: AssinaturaDaStripe;
      try {
        relida = await lerNaStripe(p.assinatura);
        jaEncerrada = encerrada(relida);
      } catch (err) {
        if (err instanceof SemTempo) throw err;
        // 404, chave de outro modo, rede: não se sabe o estado, então não é feito.
        await falhou(p, "stripe_conciliar_ler_assinatura_falhou");
        continue;
      }

      if (!jaEncerrada) {
        let pedidoEm: number | null;
        try {
          pedidoEm = (await deps.db.pedidoSegue(p.organizationId, p.assinatura))
            ? await deps.db.momentoDoPedido(p.organizationId, p.assinatura)
            : null;
        } catch {
          await falhou(p, "stripe_conciliar_reler_contrato_falhou", extra);
          continue;
        }
        if (pedidoEm === null) {
          resumo.semPedido++;
          continue;
        }
        // O período atual começou DEPOIS do pedido: houve renovação cobrada depois do estorno (o invoice.paid saiu
        // divergente, ignorado ou ainda não chegou). Cancelar agora cortaria um período pago: alguém confere.
        // Só com a assinatura `active`: em past_due/unpaid/incomplete o período novo NÃO foi pago, e segurar o
        // cancelamento deixaria a Stripe cobrando quem já foi estornado — esse caso cancela normalmente.
        const inicioDoPeriodoMs = relida.items.data[0]!.current_period_start * 1000;
        if (inicioDoPeriodoMs > pedidoEm && relida.status === "active") {
          await falhou(p, "stripe_conciliar_renovacao_depois_do_pedido", {
            ...extra,
            motivo: "periodo_atual_comecou_depois_do_pedido",
            pedido_em: new Date(pedidoEm).toISOString(),
            periodo_inicio: new Date(inicioDoPeriodoMs).toISOString(),
          });
          continue;
        }
        try {
          await naStripe((t) => deps.cancelarAssinatura(p.assinatura, t));
        } catch (err) {
          if (err instanceof SemTempo) throw err;
          let cumprido = false;
          try {
            cumprido = encerrada(await lerNaStripe(p.assinatura));
          } catch (erroDaRelida) {
            // O DELETE falhou por conta própria (antes do prazo global); só a confirmação foi cortada: a falha do
            // DELETE fica registrada (se ele tiver pegado, a rodada seguinte lê `canceled` e fecha).
            if (erroDaRelida instanceof SemTempo) {
              await falhou(p, "stripe_conciliar_cancelamento_falhou");
              throw erroDaRelida;
            }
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
        await falhou(p, "stripe_conciliar_fechar_falhou", extra);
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
