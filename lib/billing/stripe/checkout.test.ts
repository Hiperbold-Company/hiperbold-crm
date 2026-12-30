import { describe, expect, it, vi } from "vitest";

import { STRIPE_VERSION } from "@/lib/stripe/comum";

import {
  AVISO_DE_BANDEIRAS,
  corpoDaSessaoDeCheckout,
  iniciarCheckoutStripe,
  temPrecoEmDolar,
  urlsDeVoltaDaStripe,
  validadeDaSessao,
  type DbDaStripePlanos,
  type PlanoEmDolar,
} from "./checkout";
import { criarClienteStripePlanos } from "./cliente";

const ORG = "11111111-1111-4111-8111-111111111111";
const ATOR = "22222222-2222-4222-8222-222222222222";
const PLANO: PlanoEmDolar = {
  id: "33333333-3333-4333-8333-333333333333",
  code: "pro",
  name: "Pro",
  usd: { monthly: 4900, semiannual: null, yearly: 49000 },
};
const CHAVE = "sk_test_0123456789abcdef";

function resposta(status: number, corpo: unknown): Response {
  return new Response(JSON.stringify(corpo), { status, headers: { "content-type": "application/json" } });
}

function db(over: Partial<DbDaStripePlanos> = {}): DbDaStripePlanos {
  return {
    lerPlanoAVenda: vi.fn(async (code: string) => (code === "pro" ? PLANO : null)),
    lerContrato: vi.fn(async () => ({ stripeSubscriptionId: null, stripeEncerradaEm: null, asaasSubscriptionId: null, asaasEncerradaEm: null })),
    lerImpedimento: vi.fn(async () => null),
    lerCliente: vi.fn(async () => null),
    vincularCliente: vi.fn(async (_o, _m, c: string) => c),
    nomeDaOrganizacao: vi.fn(async () => "Hand Roll Sushi"),
    registrarSessaoDeCheckout: vi.fn(async () => "registrada"),
    encerrarSessaoDeCheckout: vi.fn(async () => undefined),
    ...over,
  };
}

describe("corpoDaSessaoDeCheckout", () => {
  it("assinatura em USD, endereço pela Stripe, organização no metadata da sessão e da assinatura, sem campo brasileiro", () => {
    const corpo = corpoDaSessaoDeCheckout({
      customer: "cus_abc",
      organizationId: ORG,
      plano: PLANO,
      ciclo: "yearly",
      precoCents: 49000,
      urlDeSucesso: "https://crm.exemplo.com/voltar-do-pagamento?para=stripe-sucesso",
      urlDeCancelamento: "https://crm.exemplo.com/voltar-do-pagamento?para=stripe-cancelado",
      termosVersao: "v1",
      expiraEm: 1764766200,
    });
    expect(corpo).toMatchObject({
      expires_at: 1764766200,
      mode: "subscription",
      customer: "cus_abc",
      billing_address_collection: "required",
      allow_promotion_codes: true,
      custom_text: { submit: { message: AVISO_DE_BANDEIRAS } },
      line_items: [{ quantity: 1, price_data: { currency: "usd", unit_amount: 49000, recurring: { interval: "year", interval_count: 1 } } }],
      metadata: { organization_id: ORG, plan_id: PLANO.id, ciclo: "yearly" },
      subscription_data: { metadata: { organization_id: ORG, plan_id: PLANO.id, ciclo: "yearly" } },
    });
    expect(JSON.stringify(corpo)).not.toMatch(/cpf|cnpj|tax_id/i);
  });

  it("semestral vira 6 meses", () => {
    const corpo = corpoDaSessaoDeCheckout({
      customer: "cus_abc", organizationId: ORG, plano: PLANO, ciclo: "semiannual", precoCents: 1,
      urlDeSucesso: "https://a", urlDeCancelamento: "https://b", termosVersao: "v1", expiraEm: 1,
    });
    expect(JSON.stringify(corpo)).toContain('"interval":"month","interval_count":6');
  });
});

describe("validadeDaSessao (expires_at da sessão de checkout)", () => {
  it("entre 31 e 41 min a partir de agora: acima do mínimo de 30 min da Stripe e muito abaixo das 24 h padrão", () => {
    for (const ms of [Date.UTC(2026, 11, 4, 12, 0, 0), Date.UTC(2026, 11, 4, 12, 9, 59), Date.UTC(2026, 11, 4, 12, 5, 30)]) {
      const agoraS = ms / 1000;
      const { expiraEm } = validadeDaSessao(new Date(ms));
      expect(expiraEm - agoraS).toBeGreaterThan(31 * 60 - 1);
      expect(expiraEm - agoraS).toBeLessThanOrEqual(41 * 60);
    }
  });

  it("estável dentro da janela de 10 min (a repetição com a mesma chave manda o mesmo corpo)", () => {
    const a = validadeDaSessao(new Date(Date.UTC(2026, 11, 4, 12, 0, 1)));
    const b = validadeDaSessao(new Date(Date.UTC(2026, 11, 4, 12, 9, 58)));
    const c = validadeDaSessao(new Date(Date.UTC(2026, 11, 4, 12, 10, 0)));
    expect(b).toEqual(a);
    expect(c.janela).toBe(a.janela + 1);
  });
});

describe("urlsDeVoltaDaStripe", () => {
  it("passa pela ponte com destino de lista fixa", () => {
    expect(urlsDeVoltaDaStripe("https://crm.exemplo.com/qualquer")).toEqual({
      sucesso: "https://crm.exemplo.com/voltar-do-pagamento?para=stripe-sucesso",
      cancelado: "https://crm.exemplo.com/voltar-do-pagamento?para=stripe-cancelado",
      portal: "https://crm.exemplo.com/voltar-do-pagamento?para=plano",
    });
    expect(urlsDeVoltaDaStripe("javascript:alert(1)")).toBeNull();
  });
});

describe("iniciarCheckoutStripe (fetch mockado)", () => {
  it("cria o customer ANTES da sessão, grava, e só a chave no header Authorization", async () => {
    const chamadas: Array<{ url: string; init: RequestInit }> = [];
    const fetch = vi.fn(async (url: string, init: RequestInit) => {
      chamadas.push({ url, init });
      if (url.endsWith("/customers")) return resposta(200, { id: "cus_novo123" });
      return resposta(200, { id: "cs_test_1", url: "https://checkout.stripe.com/c/pay/cs_test_1" });
    }) as unknown as typeof globalThis.fetch;
    const banco = db();
    const agora = new Date(Date.UTC(2026, 11, 4, 12, 3, 0));
    const r = await iniciarCheckoutStripe(
      { db: banco, cliente: criarClienteStripePlanos({ chave: CHAVE, fetch }), modo: "teste", urlDoApp: "https://crm.exemplo.com", agora: () => agora },
      { organizationId: ORG, actorId: ATOR, planCode: "pro", ciclo: "monthly", termosVersao: "v1", chave: "k1" },
    );
    expect(r).toEqual({ ok: true, url: "https://checkout.stripe.com/c/pay/cs_test_1", sessaoId: "cs_test_1" });
    expect(chamadas.map((c) => c.url)).toEqual(["https://api.stripe.com/v1/customers", "https://api.stripe.com/v1/checkout/sessions"]);
    expect(banco.vincularCliente).toHaveBeenCalledWith(ORG, "teste", "cus_novo123", ATOR);
    const sessao = chamadas[1]!;
    const headers = sessao.init.headers as Record<string, string>;
    expect(headers.authorization).toBe(`Bearer ${CHAVE}`);
    expect(headers["stripe-version"]).toBe(STRIPE_VERSION);
    const { janela, expiraEm } = validadeDaSessao(agora);
    expect(headers["idempotency-key"]).toBe(`hc-planos-checkout-k1-${janela}`);
    expect(sessao.url).not.toContain(CHAVE);
    const body = new URLSearchParams(String(sessao.init.body));
    expect(body.get("customer")).toBe("cus_novo123");
    expect(body.get("line_items[0][price_data][unit_amount]")).toBe("4900");
    expect(body.get("subscription_data[metadata][organization_id]")).toBe(ORG);
    // O campo de cupom (promotion code) da Stripe aparece no checkout.
    expect(body.get("allow_promotion_codes")).toBe("true");
    // A sessão expira em ~30 min (nunca nas 24 h padrão da Stripe).
    expect(body.get("expires_at")).toBe(String(expiraEm));
    expect(expiraEm - agora.getTime() / 1000).toBeLessThanOrEqual(41 * 60);
  });

  it("customer já gravado não é recriado", async () => {
    const fetch = vi.fn(async () => resposta(200, { id: "cs_1", url: "https://checkout.stripe.com/x" })) as unknown as typeof globalThis.fetch;
    const r = await iniciarCheckoutStripe(
      { db: db({ lerCliente: vi.fn(async () => "cus_existente") }), cliente: criarClienteStripePlanos({ chave: CHAVE, fetch }), modo: "teste", urlDoApp: "https://crm.exemplo.com" },
      { organizationId: ORG, actorId: ATOR, planCode: "pro", ciclo: "monthly", termosVersao: "v1" },
    );
    expect(r.ok).toBe(true);
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("recusas sem chamar a Stripe: plano fora de venda, ciclo sem preço em USD, assinatura viva", async () => {
    const fetch = vi.fn() as unknown as typeof globalThis.fetch;
    const deps = (banco: DbDaStripePlanos) => ({ db: banco, cliente: criarClienteStripePlanos({ chave: CHAVE, fetch }), modo: "teste" as const, urlDoApp: "https://crm.exemplo.com" });
    const base = { organizationId: ORG, actorId: ATOR, termosVersao: "v1" };
    expect(await iniciarCheckoutStripe(deps(db()), { ...base, planCode: "outro", ciclo: "monthly" })).toEqual({ ok: false, codigo: "plano_indisponivel" });
    expect(await iniciarCheckoutStripe(deps(db()), { ...base, planCode: "pro", ciclo: "semiannual" })).toEqual({ ok: false, codigo: "sem_preco_em_usd" });
    const viva = db({ lerContrato: vi.fn(async () => ({ stripeSubscriptionId: null, stripeEncerradaEm: null, asaasSubscriptionId: "sub_asaas", asaasEncerradaEm: null })) });
    expect(await iniciarCheckoutStripe(deps(viva), { ...base, planCode: "pro", ciclo: "monthly" })).toEqual({ ok: false, codigo: "assinatura_ativa" });
    // Período pago vigente (Pix anual, parcelado) ou pedido do Asaas com cobrança em aberto: a Stripe somaria outra cobrança.
    for (const impedimento of ["periodo_pago_vigente", "pedido_de_assinatura_aberto"]) {
      const banco = db({ lerImpedimento: vi.fn(async () => impedimento) });
      expect(await iniciarCheckoutStripe(deps(banco), { ...base, planCode: "pro", ciclo: "monthly" })).toEqual({ ok: false, codigo: "periodo_ou_cobranca_em_aberto" });
      expect(banco.lerImpedimento).toHaveBeenCalledWith(ORG);
    }
    expect(fetch).not.toHaveBeenCalled();
  });

  it("erro da Stripe vira provedor_indisponivel, sem vazar a mensagem dela", async () => {
    const fetch = vi.fn(async () => resposta(400, { error: { code: "parameter_invalid", message: `chave ${CHAVE}` } })) as unknown as typeof globalThis.fetch;
    const r = await iniciarCheckoutStripe(
      { db: db({ lerCliente: vi.fn(async () => "cus_x") }), cliente: criarClienteStripePlanos({ chave: CHAVE, fetch }), modo: "teste", urlDoApp: "https://crm.exemplo.com" },
      { organizationId: ORG, actorId: ATOR, planCode: "pro", ciclo: "monthly", termosVersao: "v1" },
    );
    expect(r).toEqual({ ok: false, codigo: "provedor_indisponivel" });
  });
});

describe("iniciarCheckoutStripe grava a sessão na trava (1268, D-254)", () => {
  const SESSAO = "cs_test_a1B2c3";
  const URL_DA_SESSAO = `https://checkout.stripe.com/c/pay/${SESSAO}`;

  /** A Stripe dublada no fetch: cria a sessão e responde ao expire. Guarda cada chamada. */
  function stripeFalsa(expire: () => Response = () => resposta(200, { id: SESSAO, status: "expired" })) {
    const chamadas: Array<{ url: string; method: string }> = [];
    const fetch = vi.fn(async (url: string, init: RequestInit) => {
      chamadas.push({ url, method: String(init.method) });
      if (url.endsWith(`/checkout/sessions/${SESSAO}/expire`)) return expire();
      return resposta(200, { id: SESSAO, url: URL_DA_SESSAO });
    }) as unknown as typeof globalThis.fetch;
    return { chamadas, cliente: criarClienteStripePlanos({ chave: CHAVE, fetch }) };
  }

  const entrada = { organizationId: ORG, actorId: ATOR, planCode: "pro", ciclo: "monthly" as const, termosVersao: "v1", chave: "k1" };

  it("grava o id e o expires_at que foram à Stripe, e só então devolve a URL", async () => {
    const banco = db({ lerCliente: vi.fn(async () => "cus_existente") });
    const { cliente, chamadas } = stripeFalsa();
    const agora = new Date(Date.UTC(2026, 11, 18, 21, 4, 0));
    const r = await iniciarCheckoutStripe({ db: banco, cliente, modo: "teste", urlDoApp: "https://crm.exemplo.com", agora: () => agora }, entrada);
    expect(r).toEqual({ ok: true, url: URL_DA_SESSAO, sessaoId: SESSAO });
    const { expiraEm } = validadeDaSessao(agora);
    expect(banco.registrarSessaoDeCheckout).toHaveBeenCalledWith(ORG, "teste", SESSAO, new Date(expiraEm * 1000), ATOR);
    expect(chamadas.some((c) => c.url.endsWith("/expire"))).toBe(false);
  });

  it("outro checkout da Stripe aberto não impede clicar Assinar de novo (mesmo gateway)", async () => {
    const banco = db({ lerCliente: vi.fn(async () => "cus_existente"), lerImpedimento: vi.fn(async () => "checkout_stripe_aberto") });
    const r = await iniciarCheckoutStripe({ db: banco, cliente: stripeFalsa().cliente, modo: "teste", urlDoApp: "https://crm.exemplo.com" }, entrada);
    expect(r.ok).toBe(true);
    expect(banco.registrarSessaoDeCheckout).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["pedido_de_assinatura_aberto", "periodo_ou_cobranca_em_aberto"],
    ["periodo_pago_vigente", "periodo_ou_cobranca_em_aberto"],
    ["assinatura_viva", "assinatura_ativa"],
    ["checkout_stripe_pago", "assinatura_ativa"],
    ["provedor_diferente", "provedor_indisponivel"],
  ])("o banco recusa a gravação (%s): a sessão recém-criada é expirada na Stripe e a URL não sai", async (recusa, codigo) => {
    const banco = db({ lerCliente: vi.fn(async () => "cus_existente"), registrarSessaoDeCheckout: vi.fn(async () => recusa) });
    const { cliente, chamadas } = stripeFalsa();
    const r = await iniciarCheckoutStripe({ db: banco, cliente, modo: "teste", urlDoApp: "https://crm.exemplo.com" }, entrada);
    expect(r).toEqual({ ok: false, codigo });
    expect(chamadas.at(-1)).toEqual({ url: `https://api.stripe.com/v1/checkout/sessions/${SESSAO}/expire`, method: "POST" });
    expect(banco.encerrarSessaoDeCheckout).toHaveBeenCalledWith(ORG, SESSAO);
  });

  it("checkout da Stripe já pago (trava): recusa como assinatura ativa, sem chamar a Stripe", async () => {
    const banco = db({ lerImpedimento: vi.fn(async () => "checkout_stripe_pago") });
    const { cliente, chamadas } = stripeFalsa();
    const r = await iniciarCheckoutStripe({ db: banco, cliente, modo: "teste", urlDoApp: "https://crm.exemplo.com" }, entrada);
    expect(r).toEqual({ ok: false, codigo: "assinatura_ativa" });
    expect(chamadas).toEqual([]);
  });

  /** Fetch que devolve uma sessão por chave de idempotência e guarda as chaves usadas. */
  function stripePorChave() {
    const chaves: string[] = [];
    const fetch = vi.fn(async (url: string, init: RequestInit) => {
      if (url.endsWith("/expire")) return resposta(200, { id: "x", status: "expired" });
      const chave = (init.headers as Record<string, string>)["idempotency-key"] ?? "";
      chaves.push(chave);
      const id = `cs_test_sessao${chaves.length}`;
      return resposta(200, { id, url: `https://checkout.stripe.com/c/pay/${id}` });
    }) as unknown as typeof globalThis.fetch;
    return { chaves, fetch, cliente: criarClienteStripePlanos({ chave: CHAVE, fetch }) };
  }

  it("a chave idempotente devolveu a sessão já encerrada: cria outra com chave NOVA e entrega a nova", async () => {
    const registrar = vi.fn(async (_o: string, _m: string, id: string) => (id === "cs_test_sessao1" ? "sessao_encerrada" : "registrada"));
    const banco = db({ lerCliente: vi.fn(async () => "cus_existente"), registrarSessaoDeCheckout: registrar });
    const s = stripePorChave();
    const agora = new Date(Date.UTC(2026, 11, 18, 21, 4, 0));
    const r = await iniciarCheckoutStripe({ db: banco, cliente: s.cliente, modo: "teste", urlDoApp: "https://crm.exemplo.com", agora: () => agora }, entrada);
    expect(r).toEqual({ ok: true, url: "https://checkout.stripe.com/c/pay/cs_test_sessao2", sessaoId: "cs_test_sessao2" });
    const { janela } = validadeDaSessao(agora);
    expect(s.chaves).toHaveLength(2);
    expect(s.chaves[0]).toBe(`hc-planos-checkout-k1-${janela}`);
    expect(s.chaves[1]).not.toBe(s.chaves[0]);
    expect(s.chaves[1]).toMatch(new RegExp(`^hc-planos-checkout-[0-9a-f-]{36}-${janela}$`));
    expect(registrar).toHaveBeenCalledTimes(2);
  });

  it("sessão encerrada de novo na segunda tentativa: para (uma tentativa só) e não entrega URL", async () => {
    const banco = db({ lerCliente: vi.fn(async () => "cus_existente"), registrarSessaoDeCheckout: vi.fn(async () => "sessao_encerrada") });
    const s = stripePorChave();
    const r = await iniciarCheckoutStripe({ db: banco, cliente: s.cliente, modo: "teste", urlDoApp: "https://crm.exemplo.com" }, entrada);
    expect(r).toEqual({ ok: false, codigo: "provedor_indisponivel" });
    expect(s.chaves).toHaveLength(2);
  });

  it("a gravação falha: expira a sessão e lança, nunca entrega URL de sessão não gravada", async () => {
    const banco = db({
      lerCliente: vi.fn(async () => "cus_existente"),
      registrarSessaoDeCheckout: vi.fn(async () => {
        throw new Error("fn_billing_stripe_registrar_sessao_checkout: 57014");
      }),
    });
    const { cliente, chamadas } = stripeFalsa();
    await expect(iniciarCheckoutStripe({ db: banco, cliente, modo: "teste", urlDoApp: "https://crm.exemplo.com" }, entrada)).rejects.toThrow(
      "fn_billing_stripe_registrar_sessao_checkout",
    );
    expect(chamadas.some((c) => c.url.endsWith(`/checkout/sessions/${SESSAO}/expire`))).toBe(true);
  });
});

describe("e-mail do customer (link de pagamento, 1319)", () => {
  /** Stripe em memória com idempotência de verdade: chave repetida devolve a resposta guardada, sem reaplicar; com outro corpo, 400. */
  function stripeComMemoria() {
    const customers = new Map<string, { email: string | null }>();
    const guardadas = new Map<string, { corpo: string; resposta: unknown }>();
    let sessoes = 0;
    let recusarEmail = false;
    const fetch = vi.fn(async (url: string, init: RequestInit) => {
      const caminho = url.replace("https://api.stripe.com/v1", "");
      const id = caminho.match(/^\/customers\/(.+)$/)?.[1];
      if (init.method === "GET") return resposta(200, { id, email: customers.get(id!)?.email ?? null });
      const corpo = String(init.body);
      const chave = (init.headers as Record<string, string>)["idempotency-key"]!;
      const guardada = guardadas.get(chave);
      if (guardada) return guardada.corpo === corpo ? resposta(200, guardada.resposta) : resposta(400, { error: { type: "idempotency_error" } });
      const dados = new URLSearchParams(corpo);
      let r: unknown;
      if (caminho === "/customers") {
        const novo = `cus_${customers.size + 1}`;
        customers.set(novo, { email: dados.get("email") });
        r = { id: novo };
      } else if (id) {
        if (recusarEmail) return resposta(400, { error: { code: "email_invalid" } });
        customers.get(id)!.email = dados.get("email");
        r = { id };
      } else {
        sessoes += 1;
        r = { id: `cs_test_s${sessoes}`, url: `https://checkout.stripe.com/c/pay/cs_test_s${sessoes}` };
      }
      guardadas.set(chave, { corpo, resposta: r });
      return resposta(200, r);
    }) as unknown as typeof globalThis.fetch;
    return { customers, sessoes: () => sessoes, recusar: () => (recusarEmail = true), cliente: criarClienteStripePlanos({ chave: CHAVE, fetch }) };
  }

  /** O vínculo como no banco: o primeiro customer gravado vence. */
  function bancoComVinculo() {
    let gravado: string | null = null;
    return db({ lerCliente: vi.fn(async () => gravado), vincularCliente: vi.fn(async (_o, _m, c: string) => (gravado ??= c)) });
  }

  const pagar = (s: ReturnType<typeof stripeComMemoria>, banco: DbDaStripePlanos, email: string | null, substituirEmail = true) =>
    iniciarCheckoutStripe(
      { db: banco, cliente: s.cliente, modo: "teste", urlDoApp: "https://crm.exemplo.com" },
      { organizationId: ORG, actorId: ATOR, planCode: "pro", ciclo: "monthly", termosVersao: "v1", email, substituirEmail },
    );

  it("A, B, A, B: cada troca vale na Stripe, num customer só", async () => {
    const s = stripeComMemoria();
    const banco = bancoComVinculo();
    for (const email of ["a@cliente.com", "b@cliente.com", "a@cliente.com", "b@cliente.com"]) {
      expect((await pagar(s, banco, email)).ok).toBe(true);
      expect([...s.customers.values()]).toEqual([{ email }]);
    }
  });

  it("dois cliques simultâneos na primeira compra: um customer só, com o e-mail", async () => {
    const s = stripeComMemoria();
    const banco = bancoComVinculo();
    const rs = await Promise.all([pagar(s, banco, "a@cliente.com"), pagar(s, banco, "a@cliente.com")]);
    expect(rs.every((r) => r.ok)).toBe(true);
    expect([...s.customers.values()]).toEqual([{ email: "a@cliente.com" }]);
  });

  it("o e-mail mudou entre duas tentativas de criação (a 1ª não gravou o vínculo): segue, sem customer órfão", async () => {
    const s = stripeComMemoria();
    const quebrado = db({ vincularCliente: vi.fn(async () => { throw new Error("57014"); }) });
    await expect(pagar(s, quebrado, "a@cliente.com")).rejects.toThrow("57014");
    expect((await pagar(s, bancoComVinculo(), "b@cliente.com")).ok).toBe(true);
    expect([...s.customers.values()]).toEqual([{ email: "b@cliente.com" }]);
  });

  it("sem substituir (e-mail do admin): preenche o vazio e não troca o que já existe", async () => {
    const s = stripeComMemoria();
    const banco = bancoComVinculo();
    await pagar(s, banco, "admin@cliente.com", false);
    await pagar(s, banco, "outro@cliente.com", false);
    expect([...s.customers.values()]).toEqual([{ email: "admin@cliente.com" }]);
  });

  it("e-mail longo vai inteiro, nunca cortado", async () => {
    const s = stripeComMemoria();
    const longo = `${"a".repeat(60)}@${"b".repeat(60)}.${"c".repeat(60)}.${"d".repeat(60)}.com`;
    await pagar(s, bancoComVinculo(), longo);
    expect([...s.customers.values()]).toEqual([{ email: longo }]);
  });

  it("a Stripe recusou o e-mail: não abre a sessão (quem abriu o link daria o dele)", async () => {
    const s = stripeComMemoria();
    s.recusar();
    expect(await pagar(s, bancoComVinculo(), "a@cliente.com")).toEqual({ ok: false, codigo: "provedor_indisponivel" });
    expect(s.sessoes()).toBe(0);
  });
});

describe("temPrecoEmDolar", () => {
  it("só com algum ciclo preenchido e positivo", () => {
    expect(temPrecoEmDolar(PLANO)).toBe(true);
    expect(temPrecoEmDolar({ usd: { monthly: null, semiannual: null, yearly: null } })).toBe(false);
  });
});

describe("a ponte da volta conhece os destinos da Stripe (lista fixa)", () => {
  it("sucesso e cancelado vão à tela Assinar com a query do aviso; o resto segue como antes", async () => {
    const { destinoDoRetornoDoCartao } = await import("@/lib/billing/asaas/retorno-do-cartao");
    expect(destinoDoRetornoDoCartao("stripe-sucesso")).toBe("/app/settings/plano/assinar?checkout=sucesso");
    expect(destinoDoRetornoDoCartao("stripe-cancelado")).toBe("/app/settings/plano/assinar?checkout=cancelado");
    expect(destinoDoRetornoDoCartao("plano")).toBe("/app/settings/plano");
    expect(destinoDoRetornoDoCartao("https://evil.example")).toBe("/onboarding/plano");
  });
});
