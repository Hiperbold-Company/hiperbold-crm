import { describe, expect, it, vi } from "vitest";

import type { AssinaturaDaStripe } from "./cliente";
import { conciliarCancelamentosStripe, FALHAS_PARA_ALARMAR, LEMBRETE_A_CADA_FALHAS, TETO_DA_CHAMADA_STRIPE_MS, type CancelamentoPendente, type DepsConciliarStripe, type DesfechoDoFechamento } from "./conciliar";

/**
 * A rodada que refaz o cancelamento na Stripe pedido pelo estorno total (D-086). O filtro de QUEM entra (cancelado,
 * pedido pendente, sem encerramento, modo da chave; outra organização e contrato sem pedido nunca) é medido no banco
 * real, em tests/invariants/planos-stripe.test.ts; aqui, o que a rodada faz com cada contrato listado.
 */

const ORG_A = "11111111-1111-4111-8111-111111111111";
const ORG_B = "22222222-2222-4222-8222-222222222222";
const ORG_C = "33333333-3333-4333-8333-333333333333";
/** `current_period_start` da assinatura de teste, em ms. */
const INICIO_DO_PERIODO_MS = 1764763200 * 1000;

function assinatura(id: string, status: string): AssinaturaDaStripe {
  return {
    id,
    customer: "cus_abc",
    status,
    cancel_at_period_end: false,
    cancel_at: null,
    metadata: {},
    items: { data: [{ current_period_start: INICIO_DO_PERIODO_MS / 1000, current_period_end: 1767441600 }] },
  };
}

/** Um banco em memória com o mesmo contrato da interface: contratos por organização. */
function cenario(
  contratos: Record<string, { sub: string; pedido: boolean; encerrada: boolean; falhas?: number; pedidoEm?: number }>,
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
  /** O pedido, por padrão, 1 h depois do início do período da assinatura de `assinatura()` (sem renovação depois dele). */
  const momentoDoPedido = vi.fn(async (org: string, sub: string) => {
    const c = contratos[org];
    if (!c || c.sub !== sub || !c.pedido || c.encerrada) return null;
    return c.pedidoEm ?? INICIO_DO_PERIODO_MS + 3_600_000;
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
    db: { listarCancelamentosPendentes: listar, pedidoSegue, momentoDoPedido, marcarCancelamentoFeito: marcar, registrarFalha },
    lerAssinatura,
    cancelarAssinatura,
    auditar,
    alarmar,
  };
  return { deps, listar, marcar, pedidoSegue, momentoDoPedido, registrarFalha, lerAssinatura, cancelarAssinatura, auditar, alarmar, contratos, statusNaStripe };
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

  it("leitura da assinatura falha (404, outro modo): falha registrada, nunca feito; alarme na 3ª falha seguida, não nas 4ª e 5ª", async () => {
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
        [ORG_C]: { sub: "sub_c", pedido: true, encerrada: false },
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
  it("Stripe lenta no 1º contrato: a chamada leva no máximo o teto de 15 s, estoura, vira falha REGISTRADA e a fila anda", async () => {
    const c = cenario(
      {
        [ORG_A]: { sub: "sub_a", pedido: true, encerrada: false },
        [ORG_B]: { sub: "sub_b", pedido: true, encerrada: false },
        [ORG_C]: { sub: "sub_c", pedido: true, encerrada: false },
      },
      { sub_a: "active", sub_b: "active", sub_c: "active" },
    );
    let relogio = 0;
    const limites: number[] = [];
    // Cada chamada consome todo o limite que recebe e falha por tempo.
    c.lerAssinatura.mockImplementation((async (_id: string, limite: number) => {
      limites.push(limite);
      relogio += limite;
      throw new Error("timeout");
    }) as never);
    const r = await conciliarCancelamentosStripe({ ...c.deps, agora: () => relogio });
    expect(TETO_DA_CHAMADA_STRIPE_MS).toBe(15_000);
    // Orçamento de 40 s: 15 s (A, estoura o teto), 15 s (B, idem), 10 s (C, cortada pelo orçamento global).
    expect(limites).toEqual([15_000, 15_000, 10_000]);
    expect(r).toMatchObject({ analisados: 3, falhas: 2, cortadoPeloTempo: true });
    // Os dois que estouraram o teto ficam registrados (vão para o fim da fila); o cortado pelo orçamento, não.
    expect(c.registrarFalha.mock.calls).toEqual([
      [ORG_A, "sub_a"],
      [ORG_B, "sub_b"],
    ]);
    expect(c.contratos[ORG_C]!.falhas).toBeUndefined();
  });

  it("assinatura fora do formato, reler o contrato e fechar no banco que falham: alarme na hora E falha registrada", async () => {
    const invalida = cenario({ [ORG_A]: { sub: "cus_naoeassinatura", pedido: true, encerrada: false } }, {});
    expect(await conciliarCancelamentosStripe(invalida.deps)).toMatchObject({ falhas: 1 });
    expect(invalida.registrarFalha).toHaveBeenCalledWith(ORG_A, "cus_naoeassinatura");
    expect(invalida.alarmar.mock.calls).toEqual([["stripe_conciliar_assinatura_invalida", { organization_id: ORG_A, falhas_seguidas: 1 }]]);

    const reler = cenario({ [ORG_A]: { sub: "sub_a", pedido: true, encerrada: false } }, { sub_a: "active" });
    reler.pedidoSegue.mockRejectedValueOnce(new Error("banco fora"));
    expect(await conciliarCancelamentosStripe(reler.deps)).toMatchObject({ falhas: 1, cancelados: 0 });
    expect(reler.registrarFalha).toHaveBeenCalledWith(ORG_A, "sub_a");
    expect(reler.alarmar.mock.calls).toEqual([["stripe_conciliar_reler_contrato_falhou", { organization_id: ORG_A, falhas_seguidas: 1 }]]);
    expect(reler.cancelarAssinatura).not.toHaveBeenCalled();

    const fechar = cenario({ [ORG_A]: { sub: "sub_a", pedido: true, encerrada: false } }, { sub_a: "active" });
    fechar.marcar.mockRejectedValueOnce(new Error("banco fora"));
    expect(await conciliarCancelamentosStripe(fechar.deps)).toMatchObject({ falhas: 1, cancelados: 0 });
    expect(fechar.registrarFalha).toHaveBeenCalledWith(ORG_A, "sub_a");
    expect(fechar.alarmar.mock.calls).toEqual([["stripe_conciliar_fechar_falhou", { organization_id: ORG_A, falhas_seguidas: 1 }]]);
  });

  it("alarme na hora: sai em toda rodada em que o código aparece, da 1ª à 14ª, com a contagem", async () => {
    expect(FALHAS_PARA_ALARMAR).toBe(3);
    expect(LEMBRETE_A_CADA_FALHAS).toBe(7);
    const c = cenario({ [ORG_A]: { sub: "cus_naoeassinatura", pedido: true, encerrada: false } }, {});
    const alarmouEm: number[] = [];
    for (let rodada = 1; rodada <= 14; rodada++) {
      const antes = c.alarmar.mock.calls.length;
      await conciliarCancelamentosStripe(c.deps);
      if (c.alarmar.mock.calls.length > antes) alarmouEm.push(rodada);
    }
    expect(c.contratos[ORG_A]!.falhas).toBe(14);
    const todas = Array.from({ length: 14 }, (_, i) => i + 1);
    expect(alarmouEm).toEqual(todas);
    expect(c.alarmar.mock.calls).toEqual(
      todas.map((n) => ["stripe_conciliar_assinatura_invalida", { organization_id: ORG_A, falhas_seguidas: n }]),
    );
  });

  it("alarme comum (sem extra na hora): calado nas 1ª e 2ª, sai na 3ª e volta na 7ª", async () => {
    const c = cenario({ [ORG_A]: { sub: "sub_a", pedido: true, encerrada: false } }, {});
    const alarmouEm: number[] = [];
    for (let rodada = 1; rodada <= 7; rodada++) {
      const antes = c.alarmar.mock.calls.length;
      await conciliarCancelamentosStripe(c.deps);
      if (c.alarmar.mock.calls.length > antes) alarmouEm.push(rodada);
    }
    expect(alarmouEm).toEqual([3, 7]);
    expect(c.alarmar.mock.calls).toEqual([
      ["stripe_conciliar_ler_assinatura_falhou", { organization_id: ORG_A, falhas_seguidas: 3 }],
      ["stripe_conciliar_ler_assinatura_falhou", { organization_id: ORG_A, falhas_seguidas: 7 }],
    ]);
  });

  it("série misturada (1ª na hora, 2ª e 3ª comuns): a 3ª alarma com o código comum", async () => {
    const c = cenario({ [ORG_A]: { sub: "sub_a", pedido: true, encerrada: false } }, { sub_a: "active" });
    // 1ª: o banco cai ao reler o contrato (alarme na hora).
    c.pedidoSegue.mockRejectedValueOnce(new Error("banco fora"));
    await conciliarCancelamentosStripe(c.deps);
    // 2ª e 3ª: a assinatura deixa de ser lida na Stripe (falha comum).
    delete c.statusNaStripe.sub_a;
    await conciliarCancelamentosStripe(c.deps);
    await conciliarCancelamentosStripe(c.deps);
    expect(c.contratos[ORG_A]!.falhas).toBe(3);
    expect(c.alarmar.mock.calls).toEqual([
      ["stripe_conciliar_reler_contrato_falhou", { organization_id: ORG_A, falhas_seguidas: 1 }],
      ["stripe_conciliar_ler_assinatura_falhou", { organization_id: ORG_A, falhas_seguidas: 3 }],
    ]);
  });

  it("série inversa (comuns ×3, na hora na 4ª): o código na hora alarma já na 4ª, com o extra", async () => {
    const c = cenario({ [ORG_A]: { sub: "sub_a", pedido: true, encerrada: false } }, {});
    for (let i = 0; i < 3; i++) await conciliarCancelamentosStripe(c.deps);
    c.statusNaStripe.sub_a = "active";
    c.pedidoSegue.mockRejectedValueOnce(new Error("banco fora"));
    await conciliarCancelamentosStripe(c.deps);
    expect(c.contratos[ORG_A]!.falhas).toBe(4);
    expect(c.alarmar.mock.calls).toEqual([
      ["stripe_conciliar_ler_assinatura_falhou", { organization_id: ORG_A, falhas_seguidas: 3 }],
      ["stripe_conciliar_reler_contrato_falhou", { organization_id: ORG_A, falhas_seguidas: 4 }],
    ]);
  });

  it("gravar a falha falha: alarma isso E o alarme na hora, que não pode se perder sem contagem", async () => {
    const c = cenario({ [ORG_A]: { sub: "cus_naoeassinatura", pedido: true, encerrada: false } }, {});
    c.registrarFalha.mockRejectedValueOnce(new Error("banco fora"));
    expect(await conciliarCancelamentosStripe(c.deps)).toMatchObject({ falhas: 1 });
    expect(c.alarmar.mock.calls).toEqual([
      ["stripe_conciliar_registrar_falha_falhou", { organization_id: ORG_A }],
      ["stripe_conciliar_assinatura_invalida", { organization_id: ORG_A }],
    ]);

    // Sem alarme na hora: só o da gravação (não há contagem para decidir o resto).
    const comum = cenario({ [ORG_A]: { sub: "sub_a", pedido: true, encerrada: false } }, {});
    comum.registrarFalha.mockRejectedValueOnce(new Error("banco fora"));
    await conciliarCancelamentosStripe(comum.deps);
    expect(comum.alarmar.mock.calls).toEqual([["stripe_conciliar_registrar_falha_falhou", { organization_id: ORG_A }]]);
  });

  it("renovação cobrada DEPOIS do pedido (período atual começou depois dele): não cancela, alarma e registra a falha", async () => {
    const c = cenario(
      { [ORG_A]: { sub: "sub_a", pedido: true, encerrada: false, pedidoEm: INICIO_DO_PERIODO_MS - 86_400_000 } },
      { sub_a: "active" },
    );
    const r = await conciliarCancelamentosStripe(c.deps);
    expect(r).toMatchObject({ analisados: 1, cancelados: 0, falhas: 1 });
    expect(c.cancelarAssinatura).not.toHaveBeenCalled();
    expect(c.marcar).not.toHaveBeenCalled();
    expect(c.statusNaStripe.sub_a).toBe("active");
    expect(c.registrarFalha).toHaveBeenCalledWith(ORG_A, "sub_a");
    expect(c.alarmar.mock.calls).toEqual([
      [
        "stripe_conciliar_renovacao_depois_do_pedido",
        {
          organization_id: ORG_A,
          motivo: "periodo_atual_comecou_depois_do_pedido",
          pedido_em: new Date(INICIO_DO_PERIODO_MS - 86_400_000).toISOString(),
          periodo_inicio: new Date(INICIO_DO_PERIODO_MS).toISOString(),
          falhas_seguidas: 1,
        },
      ],
    ]);
  });

  it.each(["past_due", "unpaid", "incomplete"])(
    "período novo depois do pedido mas NÃO pago (%s): cancela normalmente, sem segurar",
    async (status) => {
      const c = cenario(
        { [ORG_A]: { sub: "sub_a", pedido: true, encerrada: false, pedidoEm: INICIO_DO_PERIODO_MS - 86_400_000 } },
        { sub_a: status },
      );
      expect(await conciliarCancelamentosStripe(c.deps)).toMatchObject({ cancelados: 1, falhas: 0 });
      expect(c.cancelarAssinatura).toHaveBeenCalledTimes(1);
      expect(c.alarmar).not.toHaveBeenCalled();
    },
  );

  it("pedido feito depois do início do período atual (o caso comum): cancela normalmente", async () => {
    const c = cenario({ [ORG_A]: { sub: "sub_a", pedido: true, encerrada: false, pedidoEm: INICIO_DO_PERIODO_MS + 1 } }, { sub_a: "active" });
    expect(await conciliarCancelamentosStripe(c.deps)).toMatchObject({ cancelados: 1, falhas: 0 });
    expect(c.alarmar).not.toHaveBeenCalled();
  });

  it("momentoDoPedido decide a guarda com a assinatura active: pedido ANTES do início do período segura, DEPOIS cancela", async () => {
    // Pedido 1 s antes do início do período atual: a renovação começou depois dele, segura (falha + alarme).
    const antes = cenario({ [ORG_A]: { sub: "sub_a", pedido: true, encerrada: false } }, { sub_a: "active" });
    antes.momentoDoPedido.mockResolvedValueOnce(INICIO_DO_PERIODO_MS - 1_000);
    expect(await conciliarCancelamentosStripe(antes.deps)).toMatchObject({ cancelados: 0, falhas: 1 });
    expect(antes.momentoDoPedido).toHaveBeenCalledWith(ORG_A, "sub_a");
    expect(antes.cancelarAssinatura).not.toHaveBeenCalled();
    expect(antes.alarmar.mock.calls.map((a) => a[0])).toEqual(["stripe_conciliar_renovacao_depois_do_pedido"]);

    // Pedido 1 s depois do início do período atual: nada foi renovado depois dele, cancela.
    const depois = cenario({ [ORG_A]: { sub: "sub_a", pedido: true, encerrada: false } }, { sub_a: "active" });
    depois.momentoDoPedido.mockResolvedValueOnce(INICIO_DO_PERIODO_MS + 1_000);
    expect(await conciliarCancelamentosStripe(depois.deps)).toMatchObject({ cancelados: 1, falhas: 0 });
    expect(depois.momentoDoPedido).toHaveBeenCalledWith(ORG_A, "sub_a");
    expect(depois.cancelarAssinatura).toHaveBeenCalledWith("sub_a", expect.any(Number));
    expect(depois.alarmar).not.toHaveBeenCalled();
  });

  it("o pedido some entre a releitura e o momento do pedido: não cancela (semPedido)", async () => {
    const c = cenario({ [ORG_A]: { sub: "sub_a", pedido: true, encerrada: false } }, { sub_a: "active" });
    c.momentoDoPedido.mockResolvedValueOnce(null);
    expect(await conciliarCancelamentosStripe(c.deps)).toMatchObject({ semPedido: 1, cancelados: 0, falhas: 0 });
    expect(c.cancelarAssinatura).not.toHaveBeenCalled();
  });
  it("DELETE estoura o teto e a releitura de confirmação é cortada pelo orçamento: a falha do DELETE fica registrada", async () => {
    const c = cenario({ [ORG_A]: { sub: "sub_a", pedido: true, encerrada: false } }, { sub_a: "active" });
    let relogio = 0;
    let leituras = 0;
    c.lerAssinatura.mockImplementation((async (id: string, limite: number) => {
      leituras++;
      if (leituras === 1) {
        relogio += 12_000; // a 1ª leitura responde em 12 s
        return assinatura(id, "active");
      }
      relogio += limite; // a releitura consome o que sobra do orçamento e cai
      throw new Error("timeout");
    }) as never);
    c.cancelarAssinatura.mockImplementation((async (_id: string, limite: number) => {
      relogio += limite; // o DELETE estoura o teto de 15 s
      throw new Error("timeout");
    }) as never);
    const r = await conciliarCancelamentosStripe({ ...c.deps, agora: () => relogio });
    expect(r).toMatchObject({ analisados: 1, falhas: 1, cortadoPeloTempo: true, cancelados: 0 });
    expect(c.registrarFalha).toHaveBeenCalledWith(ORG_A, "sub_a");
    expect(c.marcar).not.toHaveBeenCalled();
  });
});
