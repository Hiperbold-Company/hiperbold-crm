import { describe, expect, it, vi } from "vitest";

import type { AssinaturaDaStripe } from "./cliente";
import { conciliarCancelamentosStripe, type CancelamentoPendente, type DepsConciliarStripe, type DesfechoDoFechamento } from "./conciliar";

/**
 * A rodada que refaz o cancelamento na Stripe pedido pelo estorno total (D-086). O filtro de QUEM entra (cancelado,
 * pedido pendente, sem encerramento, modo da chave; outra organização e contrato sem pedido nunca) é medido no banco
 * real, em tests/invariants/planos-stripe.test.ts; aqui, o que a rodada faz com cada contrato listado.
 */

const ORG_A = "11111111-1111-4111-8111-111111111111";
const ORG_B = "22222222-2222-4222-8222-222222222222";

function assinatura(id: string, status: string): AssinaturaDaStripe {
  return {
    id,
    customer: "cus_abc",
    status,
    cancel_at_period_end: false,
    cancel_at: null,
    metadata: {},
    items: { data: [{ current_period_start: 1764763200, current_period_end: 1767441600 }] },
  };
}

/** Um banco em memória com o mesmo contrato da interface: contratos por organização. */
function cenario(
  contratos: Record<string, { sub: string; pedido: boolean; encerrada: boolean; falhas?: number }>,
  statusNaStripe: Record<string, string>,
) {
  const listar = vi.fn(async (_modo: string, _limite: number): Promise<CancelamentoPendente[]> =>
    Object.entries(contratos)
      .filter(([, c]) => c.pedido && !c.encerrada)
      .map(([org, c]) => ({ organizationId: org, assinatura: c.sub })),
  );
  const marcar = vi.fn(async (org: string, sub: string): Promise<DesfechoDoFechamento> => {
    const c = contratos[org];
    if (!c || c.sub !== sub) return "nao_confere";
    if (c.encerrada) return "ja_encerrada";
    if (!c.pedido) return "sem_pedido";
    c.encerrada = true;
    return "marcado";
  });
  const pedidoSegue = vi.fn(async (org: string, sub: string) => {
    const c = contratos[org];
    return Boolean(c && c.sub === sub && c.pedido && !c.encerrada);
  });
  const registrarFalha = vi.fn(async (org: string, sub: string) => {
    const c = contratos[org];
    if (!c || c.sub !== sub || !c.pedido || c.encerrada) return 0;
    c.falhas = (c.falhas ?? 0) + 1;
    return c.falhas;
  });
  const lerAssinatura = vi.fn(async (id: string, _tempoLimiteMs: number) => {
    const status = statusNaStripe[id];
    if (!status) throw new Error("resource_missing");
    return assinatura(id, status);
  });
  const cancelarAssinatura = vi.fn(async (id: string, _tempoLimiteMs: number) => {
    statusNaStripe[id] = "canceled";
  });
  const auditar = vi.fn<DepsConciliarStripe["auditar"]>(async () => undefined);
  const alarmar = vi.fn<DepsConciliarStripe["alarmar"]>();
  const deps: DepsConciliarStripe = {
    modo: "teste",
    db: { listarCancelamentosPendentes: listar, pedidoSegue, marcarCancelamentoFeito: marcar, registrarFalha },
    lerAssinatura,
    cancelarAssinatura,
    auditar,
    alarmar,
  };
  return { deps, listar, marcar, pedidoSegue, registrarFalha, lerAssinatura, cancelarAssinatura, auditar, alarmar, contratos, statusNaStripe };
}

describe("conciliarCancelamentosStripe", () => {
  it("cancela a assinatura pendente, fecha no banco e audita; a rodada seguinte não acha mais nada", async () => {
    const c = cenario({ [ORG_A]: { sub: "sub_a", pedido: true, encerrada: false } }, { sub_a: "active" });
    const r = await conciliarCancelamentosStripe(c.deps);
    expect(r).toEqual({ analisados: 1, cancelados: 1, jaEncerrados: 0, semPedido: 0, falhas: 0, cortadoPeloTempo: false });
    expect(c.listar).toHaveBeenCalledWith("teste", 50);
    expect(c.cancelarAssinatura).toHaveBeenCalledWith("sub_a", expect.any(Number));
    expect(c.marcar).toHaveBeenCalledWith(ORG_A, "sub_a");
    expect(c.auditar).toHaveBeenCalledWith({
      organizationId: ORG_A,
      metadata: { origem: "conciliacao", cancelamento_na_stripe: "feito", assinatura_ja_encerrada_na_stripe: false },
    });
    expect(c.contratos[ORG_A]!.encerrada).toBe(true);

    const de_novo = await conciliarCancelamentosStripe(c.deps);
    expect(de_novo.analisados).toBe(0);
    expect(c.cancelarAssinatura).toHaveBeenCalledTimes(1);
  });

  it("assinatura já canceled (ou incomplete_expired) na Stripe: conta como feito, sem DELETE", async () => {
    const c = cenario(
      { [ORG_A]: { sub: "sub_a", pedido: true, encerrada: false }, [ORG_B]: { sub: "sub_b", pedido: true, encerrada: false } },
      { sub_a: "canceled", sub_b: "incomplete_expired" },
    );
    const r = await conciliarCancelamentosStripe(c.deps);
    expect(r).toMatchObject({ analisados: 2, cancelados: 0, jaEncerrados: 2, falhas: 0 });
    expect(c.cancelarAssinatura).not.toHaveBeenCalled();
    expect(c.auditar.mock.calls.map((a) => a[0].metadata.assinatura_ja_encerrada_na_stripe)).toEqual([true, true]);
  });

  it("só toca os contratos listados: contrato sem pedido e de outra organização não recebem DELETE nem fechamento", async () => {
    const c = cenario(
      { [ORG_A]: { sub: "sub_a", pedido: true, encerrada: false }, [ORG_B]: { sub: "sub_b", pedido: false, encerrada: false } },
      { sub_a: "active", sub_b: "active" },
    );
    await conciliarCancelamentosStripe(c.deps);
    expect(c.cancelarAssinatura.mock.calls.map((a) => a[0])).toEqual(["sub_a"]);
    expect(c.marcar.mock.calls).toEqual([[ORG_A, "sub_a"]]);
    expect(c.contratos[ORG_B]).toEqual({ sub: "sub_b", pedido: false, encerrada: false });
    expect(c.statusNaStripe.sub_b).toBe("active");
  });

  it("o pedido some antes do DELETE (o cliente pagou de novo): não cancela", async () => {
    const c = cenario({ [ORG_A]: { sub: "sub_a", pedido: true, encerrada: false } }, { sub_a: "active" });
    c.pedidoSegue.mockImplementationOnce(async () => false);
    const r = await conciliarCancelamentosStripe(c.deps);
    expect(r).toMatchObject({ semPedido: 1, cancelados: 0, falhas: 0 });
    expect(c.cancelarAssinatura).not.toHaveBeenCalled();
    expect(c.marcar).not.toHaveBeenCalled();
    expect(c.auditar).not.toHaveBeenCalled();
  });

  it("leitura da assinatura falha (404, outro modo): falha registrada, nunca feito; alarme UMA vez, na 3ª falha seguida", async () => {
    const c = cenario({ [ORG_A]: { sub: "sub_a", pedido: true, encerrada: false } }, {});
    for (let rodada = 1; rodada <= 5; rodada++) {
      const r = await conciliarCancelamentosStripe(c.deps);
      expect(r).toMatchObject({ analisados: 1, falhas: 1, cancelados: 0, jaEncerrados: 0 });
    }
    expect(c.registrarFalha).toHaveBeenCalledTimes(5);
    expect(c.contratos[ORG_A]!.falhas).toBe(5);
    expect(c.cancelarAssinatura).not.toHaveBeenCalled();
    expect(c.marcar).not.toHaveBeenCalled();
    expect(c.alarmar.mock.calls).toEqual([["stripe_conciliar_ler_assinatura_falhou", { organization_id: ORG_A, falhas_seguidas: 3 }]]);
  });

  it("assinatura que nunca se lê não trava as outras: a rodada segue para o contrato seguinte", async () => {
    const c = cenario(
      { [ORG_A]: { sub: "sub_a", pedido: true, encerrada: false }, [ORG_B]: { sub: "sub_b", pedido: true, encerrada: false } },
      { sub_b: "active" },
    );
    const r = await conciliarCancelamentosStripe(c.deps);
    expect(r).toMatchObject({ analisados: 2, falhas: 1, cancelados: 1 });
    expect(c.contratos[ORG_B]!.encerrada).toBe(true);
  });

  it("cada chamada à Stripe leva como limite o tempo que resta, e a rodada nunca passa do orçamento", async () => {
    const c = cenario(
      {
        [ORG_A]: { sub: "sub_a", pedido: true, encerrada: false },
        [ORG_B]: { sub: "sub_b", pedido: true, encerrada: false },
        "33333333-3333-4333-8333-333333333333": { sub: "sub_c", pedido: true, encerrada: false },
      },
      { sub_a: "active", sub_b: "active", sub_c: "active" },
    );
    let relogio = 0;
    const limites: number[] = [];
    // Uma Stripe lenta que nunca responde a tempo: cada chamada consome todo o limite que recebe e falha.
    const lenta = async (_id: string, limite: number) => {
      limites.push(limite);
      relogio += Math.min(limite, 3_000);
      throw new Error("timeout");
    };
    c.lerAssinatura.mockImplementation(lenta as never);
    const r = await conciliarCancelamentosStripe({ ...c.deps, orcamentoMs: 5_000, agora: () => relogio });
    expect(limites).toEqual([5_000, 2_000]);
    expect(relogio).toBeLessThanOrEqual(5_000);
    expect(r).toMatchObject({ cortadoPeloTempo: true, analisados: 2, falhas: 1 });
    // A chamada cortada pelo prazo não conta como falha do contrato.
    expect(c.registrarFalha).toHaveBeenCalledTimes(1);
    expect(c.cancelarAssinatura).not.toHaveBeenCalled();
  });

  it("DELETE falha e a assinatura segue ativa: falha e fica para a próxima; DELETE falha mas a relida já está canceled: feito", async () => {
    const c = cenario({ [ORG_A]: { sub: "sub_a", pedido: true, encerrada: false } }, { sub_a: "active" });
    c.cancelarAssinatura.mockImplementationOnce(async () => {
      throw new Error("fora");
    });
    expect(await conciliarCancelamentosStripe(c.deps)).toMatchObject({ falhas: 1, cancelados: 0 });
    expect(c.marcar).not.toHaveBeenCalled();
    expect(c.contratos[ORG_A]!.encerrada).toBe(false);

    c.cancelarAssinatura.mockImplementationOnce(async (id: string, _t: number) => {
      c.statusNaStripe[id] = "canceled";
      throw new Error("timeout depois de cancelar");
    });
    expect(await conciliarCancelamentosStripe(c.deps)).toMatchObject({ falhas: 0, jaEncerrados: 1 });
    expect(c.contratos[ORG_A]!.encerrada).toBe(true);
  });

  it("orçamento de tempo esgotado: não começa contrato novo e marca cortadoPeloTempo", async () => {
    const c = cenario(
      { [ORG_A]: { sub: "sub_a", pedido: true, encerrada: false }, [ORG_B]: { sub: "sub_b", pedido: true, encerrada: false } },
      { sub_a: "active", sub_b: "active" },
    );
    let relogio = 0;
    c.cancelarAssinatura.mockImplementation(async (id: string) => {
      relogio += 1_500; // uma Stripe lenta: cada DELETE leva 1,5 s
      c.statusNaStripe[id] = "canceled";
    });
    const r = await conciliarCancelamentosStripe({ ...c.deps, orcamentoMs: 2_000, agora: () => relogio });
    expect(r).toMatchObject({ analisados: 1, cancelados: 1, cortadoPeloTempo: true });
    expect(c.cancelarAssinatura.mock.calls.map((a) => a[0])).toEqual(["sub_a"]);
    expect(c.contratos[ORG_B]!.encerrada).toBe(false);
  });

  it("assinatura fora do formato sub_ e erro ao listar: falha, sem chamar a Stripe", async () => {
    const c = cenario({ [ORG_A]: { sub: "cus_naoeassinatura", pedido: true, encerrada: false } }, {});
    expect(await conciliarCancelamentosStripe(c.deps)).toMatchObject({ analisados: 1, falhas: 1 });
    expect(c.lerAssinatura).not.toHaveBeenCalled();

    c.listar.mockRejectedValueOnce(new Error("banco fora"));
    expect(await conciliarCancelamentosStripe(c.deps)).toEqual({ analisados: 0, cancelados: 0, jaEncerrados: 0, semPedido: 0, falhas: 1, cortadoPeloTempo: false });
  });
});
