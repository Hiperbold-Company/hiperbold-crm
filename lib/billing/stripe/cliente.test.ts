/**
 * Portal de cobrança dos planos (D-253): toda sessão leva a configuração fixa SEM troca de plano
 * (`subscription_update` desligado), achada pela marca ou criada pelo código. Mede pelo cliente real,
 * com o `fetch` injetado no lugar da rede.
 */
import { describe, expect, it, vi } from "vitest";

import { criarClienteStripePlanos, ErroDaStripePlanos, MARCA_DO_PORTAL, VALIDADE_DA_CONFIGURACAO_MS } from "./cliente";

function resposta(status: number, corpo: unknown): Response {
  return new Response(JSON.stringify(corpo), { status, headers: { "content-type": "application/json" } });
}

let n = 0;
/** Chave falsa por caso: o id da configuração fica em memória por chave. */
const novaChave = () => `sk_test_portal${String(++n).padStart(6, "0")}abcdef`;

interface Chamada {
  metodo: string;
  caminho: string;
  corpo: URLSearchParams;
}

function stripeFalsa(opcoes: { lista?: unknown[]; criada?: Record<string, unknown>; falhaAoCriar?: boolean } = {}) {
  const chamadas: Chamada[] = [];
  const fetch = vi.fn(async (url: string, init: RequestInit) => {
    const caminho = url.replace("https://api.stripe.com/v1", "");
    chamadas.push({ metodo: init.method ?? "GET", caminho, corpo: new URLSearchParams(typeof init.body === "string" ? init.body : "") });
    if (caminho.startsWith("/billing_portal/configurations") && init.method === "GET") {
      return resposta(200, { data: opcoes.lista ?? [] });
    }
    if (caminho === "/billing_portal/configurations") {
      if (opcoes.falhaAoCriar) return resposta(400, { error: { code: "parameter_invalid" } });
      return resposta(
        200,
        opcoes.criada ?? { id: "bpc_criada1", active: true, metadata: { hiperbold_portal: MARCA_DO_PORTAL }, features: { subscription_update: { enabled: false } } },
      );
    }
    if (caminho === "/billing_portal/sessions") return resposta(200, { url: "https://billing.stripe.com/p/session/x" });
    return resposta(404, { error: { code: "resource_missing" } });
  }) as unknown as typeof globalThis.fetch;
  return { fetch, chamadas };
}

const sessoes = (c: Chamada[]) => c.filter((x) => x.caminho === "/billing_portal/sessions");
const criacoes = (c: Chamada[]) => c.filter((x) => x.caminho === "/billing_portal/configurations" && x.metodo === "POST");

describe("portal dos planos: configuração fixa sem troca de plano", () => {
  it("sem configuração na conta: cria uma com subscription_update desligado e a sessão a usa", async () => {
    const { fetch, chamadas } = stripeFalsa();
    const url = await criarClienteStripePlanos({ chave: novaChave(), fetch }).criarSessaoDoPortal("cus_1", "https://crm.exemplo.com/app/plano");
    expect(url).toBe("https://billing.stripe.com/p/session/x");

    const [criacao] = criacoes(chamadas);
    expect(criacao).toBeDefined();
    const corpo = criacao!.corpo;
    expect(corpo.get("features[subscription_update][enabled]")).toBe("false");
    expect(corpo.get("features[payment_method_update][enabled]")).toBe("true");
    expect(corpo.get("features[invoice_history][enabled]")).toBe("true");
    expect(corpo.get("features[subscription_cancel][enabled]")).toBe("true");
    expect(corpo.get("features[subscription_cancel][mode]")).toBe("at_period_end");
    expect(corpo.get("metadata[hiperbold_portal]")).toBe(MARCA_DO_PORTAL);
    // Nenhum campo que ligue a troca de plano.
    expect([...corpo.entries()].filter(([k, v]) => k.startsWith("features[subscription_update]") && v !== "false")).toEqual([]);

    const [sessao] = sessoes(chamadas);
    expect(sessao!.corpo.get("configuration")).toBe("bpc_criada1");
    expect(sessao!.corpo.get("customer")).toBe("cus_1");
  });

  it("a configuração fica em memória por chave: a segunda sessão não lista nem cria de novo", async () => {
    const chave = novaChave();
    const { fetch, chamadas } = stripeFalsa();
    const cliente = criarClienteStripePlanos({ chave, fetch });
    await cliente.criarSessaoDoPortal("cus_1", "https://crm.exemplo.com/app/plano");
    await criarClienteStripePlanos({ chave, fetch }).criarSessaoDoPortal("cus_2", "https://crm.exemplo.com/app/plano");
    expect(chamadas.filter((c) => c.caminho.startsWith("/billing_portal/configurations"))).toHaveLength(2); // 1 GET + 1 POST
    expect(sessoes(chamadas).map((s) => s.corpo.get("configuration"))).toEqual(["bpc_criada1", "bpc_criada1"]);
  });

  it("reusa a configuração marcada que já existe; ignora a marcada com troca de plano ligada e a do painel", async () => {
    const { fetch, chamadas } = stripeFalsa({
      lista: [
        { id: "bpc_padrao", active: true, metadata: {}, features: { subscription_update: { enabled: true } } },
        { id: "bpc_adulterada", active: true, metadata: { hiperbold_portal: MARCA_DO_PORTAL }, features: { subscription_update: { enabled: true } } },
        { id: "bpc_nossa", active: true, metadata: { hiperbold_portal: MARCA_DO_PORTAL }, features: { subscription_update: { enabled: false } } },
      ],
    });
    await criarClienteStripePlanos({ chave: novaChave(), fetch }).criarSessaoDoPortal("cus_1", "https://crm.exemplo.com/app/plano");
    expect(criacoes(chamadas)).toHaveLength(0);
    expect(sessoes(chamadas)[0]!.corpo.get("configuration")).toBe("bpc_nossa");
  });

  it("criada pela Stripe com a troca de plano ligada: não abre a sessão (falha fechada)", async () => {
    const { fetch, chamadas } = stripeFalsa({
      criada: { id: "bpc_x", active: true, metadata: { hiperbold_portal: MARCA_DO_PORTAL }, features: { subscription_update: { enabled: true } } },
    });
    await expect(criarClienteStripePlanos({ chave: novaChave(), fetch }).criarSessaoDoPortal("cus_1", "https://crm.exemplo.com/app/plano")).rejects.toBeInstanceOf(
      ErroDaStripePlanos,
    );
    expect(sessoes(chamadas)).toHaveLength(0);
  });

  it("sem conseguir criar a configuração: não abre a sessão, e a falha não fica em cache", async () => {
    const chave = novaChave();
    const falha = stripeFalsa({ falhaAoCriar: true });
    await expect(criarClienteStripePlanos({ chave, fetch: falha.fetch }).criarSessaoDoPortal("cus_1", "https://crm.exemplo.com/app/plano")).rejects.toBeInstanceOf(
      ErroDaStripePlanos,
    );
    expect(sessoes(falha.chamadas)).toHaveLength(0);

    const ok = stripeFalsa();
    await criarClienteStripePlanos({ chave, fetch: ok.fetch }).criarSessaoDoPortal("cus_1", "https://crm.exemplo.com/app/plano");
    expect(sessoes(ok.chamadas)[0]!.corpo.get("configuration")).toBe("bpc_criada1");
  });
});

const NOSSA = { active: true, metadata: { hiperbold_portal: MARCA_DO_PORTAL }, features: { subscription_update: { enabled: false } } };
const DO_PAINEL = { active: true, metadata: {}, features: { subscription_update: { enabled: true } } };

describe("portal dos planos: cache curto, nova tentativa e paginação", () => {
  it("o id vale 10 minutos: depois disso a listagem é refeita", async () => {
    const chave = novaChave();
    let relogio = 1_000_000;
    const { fetch, chamadas } = stripeFalsa({ lista: [{ id: "bpc_nossa", ...NOSSA }] });
    const cliente = () => criarClienteStripePlanos({ chave, fetch, agora: () => relogio });
    await cliente().criarSessaoDoPortal("cus_1", "https://crm.exemplo.com/app/plano");
    relogio += VALIDADE_DA_CONFIGURACAO_MS - 1;
    await cliente().criarSessaoDoPortal("cus_1", "https://crm.exemplo.com/app/plano");
    const listagens = () => chamadas.filter((c) => c.caminho.startsWith("/billing_portal/configurations?")).length;
    expect(listagens()).toBe(1);
    relogio += 2;
    await cliente().criarSessaoDoPortal("cus_1", "https://crm.exemplo.com/app/plano");
    expect(listagens()).toBe(2);
  });

  it("sessão recusada com a configuração em cache: descarta o id, relê e tenta uma vez", async () => {
    const chave = novaChave();
    const chamadas: string[] = [];
    let configuracaoValida = "bpc_velha";
    const fetch = vi.fn(async (url: string, init: RequestInit) => {
      const caminho = url.replace("https://api.stripe.com/v1", "");
      chamadas.push(`${init.method} ${caminho}`);
      if (caminho.startsWith("/billing_portal/configurations?")) {
        return resposta(200, { data: [{ id: configuracaoValida, ...NOSSA }], has_more: false });
      }
      if (caminho === "/billing_portal/sessions") {
        const usada = new URLSearchParams(String(init.body)).get("configuration");
        if (usada !== configuracaoValida) return resposta(400, { error: { code: "resource_missing" } });
        return resposta(200, { url: "https://billing.stripe.com/p/session/ok" });
      }
      return resposta(404, { error: { code: "resource_missing" } });
    }) as unknown as typeof globalThis.fetch;
    const cliente = () => criarClienteStripePlanos({ chave, fetch });
    await cliente().criarSessaoDoPortal("cus_1", "https://crm.exemplo.com/app/plano");
    // Alguém apagou a configuração no painel e o código recriou outra.
    configuracaoValida = "bpc_nova";
    chamadas.length = 0;
    expect(await cliente().criarSessaoDoPortal("cus_1", "https://crm.exemplo.com/app/plano")).toBe("https://billing.stripe.com/p/session/ok");
    expect(chamadas.filter((c) => c === "POST /billing_portal/sessions")).toHaveLength(2);
    expect(chamadas.filter((c) => c.startsWith("GET /billing_portal/configurations?"))).toHaveLength(1);
  });

  it("recusada de novo depois de reler: o erro sobe (uma tentativa só)", async () => {
    const { fetch } = stripeFalsa({ lista: [{ id: "bpc_nossa", ...NOSSA }] });
    const recusa = vi.fn(async (url: string, init: RequestInit) =>
      url.endsWith("/billing_portal/sessions") ? resposta(400, { error: { code: "resource_missing" } }) : (fetch as unknown as typeof recusa)(url, init),
    ) as unknown as typeof globalThis.fetch;
    const chave = novaChave();
    await expect(criarClienteStripePlanos({ chave, fetch: recusa }).criarSessaoDoPortal("cus_1", "https://x.exemplo.com")).rejects.toBeInstanceOf(ErroDaStripePlanos);
    const sessoesFeitas = (recusa as unknown as { mock: { calls: unknown[][] } }).mock.calls.filter((c) => String(c[0]).endsWith("/billing_portal/sessions"));
    expect(sessoesFeitas).toHaveLength(2);
  });

  it("pagina a listagem com starting_after até achar a nossa", async () => {
    const urls: string[] = [];
    const fetch = vi.fn(async (url: string, init: RequestInit) => {
      const caminho = url.replace("https://api.stripe.com/v1", "");
      urls.push(caminho);
      if (caminho.startsWith("/billing_portal/configurations?")) {
        if (!caminho.includes("starting_after")) return resposta(200, { data: [{ id: "bpc_p1", ...DO_PAINEL }], has_more: true });
        return resposta(200, { data: [{ id: "bpc_achada", ...NOSSA }], has_more: false });
      }
      if (caminho === "/billing_portal/sessions" && init.method === "POST") return resposta(200, { url: "https://billing.stripe.com/p/session/x" });
      return resposta(404, { error: { code: "resource_missing" } });
    }) as unknown as typeof globalThis.fetch;
    await criarClienteStripePlanos({ chave: novaChave(), fetch }).criarSessaoDoPortal("cus_1", "https://x.exemplo.com");
    expect(urls.filter((u) => u.startsWith("/billing_portal/configurations?"))).toEqual([
      "/billing_portal/configurations?active=true&limit=100",
      "/billing_portal/configurations?active=true&limit=100&starting_after=bpc_p1",
    ]);
    expect(urls).not.toContain("/billing_portal/configurations");
  });
});

describe("reembolso e disputa: cobrança e fatura pela API", () => {
  it("faturaDoPagamento filtra pelo PaymentIntent e devolve a fatura paga", async () => {
    let pedido = "";
    const fetch = vi.fn(async (url: string) => {
      pedido = url;
      return resposta(200, { data: [{ invoice: "in_aberta", status: "open" }, { invoice: "in_paga", status: "paid" }] });
    }) as unknown as typeof globalThis.fetch;
    expect(await criarClienteStripePlanos({ chave: novaChave(), fetch }).faturaDoPagamento("pi_123")).toBe("in_paga");
    const q = new URL(pedido).searchParams;
    expect(new URL(pedido).pathname).toBe("/v1/invoice_payments");
    expect(q.get("payment[type]")).toBe("payment_intent");
    expect(q.get("payment[payment_intent]")).toBe("pi_123");
  });

  it("sem fatura paga: null; id que não é PaymentIntent nem vai à rede", async () => {
    const fetch = vi.fn(async () => resposta(200, { data: [] })) as unknown as typeof globalThis.fetch;
    const c = criarClienteStripePlanos({ chave: novaChave(), fetch });
    expect(await c.faturaDoPagamento("pi_semfatura")).toBeNull();
    await expect(c.faturaDoPagamento("in_x")).rejects.toBeInstanceOf(ErroDaStripePlanos);
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("lerCobranca lê customer, PaymentIntent e o total reembolsado", async () => {
    const fetch = vi.fn(async () =>
      resposta(200, { id: "ch_1", customer: "cus_1", payment_intent: "pi_1", amount: 4900, amount_refunded: 1000, currency: "usd" }),
    ) as unknown as typeof globalThis.fetch;
    expect(await criarClienteStripePlanos({ chave: novaChave(), fetch }).lerCobranca("ch_1")).toEqual({
      id: "ch_1",
      customer: "cus_1",
      payment_intent: "pi_1",
      amount: 4900,
      amount_refunded: 1000,
      currency: "usd",
    });
  });
});

describe("cancelarAssinatura: o corte do estorno total (D-086)", () => {
  it("DELETE /subscriptions/{id}, sem corpo nem chave de idempotência", async () => {
    let pedido: { url: string; init: RequestInit } | null = null;
    const fetch = vi.fn(async (url: string, init: RequestInit) => {
      pedido = { url, init };
      return resposta(200, { id: "sub_1abc", status: "canceled" });
    }) as unknown as typeof globalThis.fetch;
    await criarClienteStripePlanos({ chave: novaChave(), fetch }).cancelarAssinatura("sub_1abc");
    expect(pedido!.url).toBe("https://api.stripe.com/v1/subscriptions/sub_1abc");
    expect(pedido!.init.method).toBe("DELETE");
    expect(pedido!.init.body).toBeUndefined();
    expect((pedido!.init.headers as Record<string, string>)["idempotency-key"]).toBeUndefined();
  });

  it("recusa da Stripe propaga como ErroDaStripePlanos; id que não é sub_ nem vai à rede", async () => {
    const fetch = vi.fn(async () => resposta(404, { error: { code: "resource_missing" } })) as unknown as typeof globalThis.fetch;
    const c = criarClienteStripePlanos({ chave: novaChave(), fetch });
    await expect(c.cancelarAssinatura("sub_naoexiste")).rejects.toBeInstanceOf(ErroDaStripePlanos);
    await expect(c.cancelarAssinatura("cus_1")).rejects.toBeInstanceOf(ErroDaStripePlanos);
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("falha transitória: o padrão (webhook) tenta 2 vezes; com tentativas: 1 (conciliação) tenta uma só", async () => {
    const fetch = vi.fn(async () => resposta(503, { error: { code: "api_error" } })) as unknown as typeof globalThis.fetch;
    const c = criarClienteStripePlanos({ chave: novaChave(), fetch });
    await expect(c.cancelarAssinatura("sub_1abc")).rejects.toBeInstanceOf(ErroDaStripePlanos);
    expect(fetch).toHaveBeenCalledTimes(2);
    await expect(c.cancelarAssinatura("sub_1abc", { tentativas: 1, tempoLimiteMs: 5_000 })).rejects.toBeInstanceOf(ErroDaStripePlanos);
    await expect(c.lerAssinatura("sub_1abc", { tentativas: 1, tempoLimiteMs: 5_000 })).rejects.toBeInstanceOf(ErroDaStripePlanos);
    expect(fetch).toHaveBeenCalledTimes(4);
  });
});
