/**
 * O link fixo de pagamento (migration 1266): a regra inteira, com a Stripe de verdade só na borda HTTP
 * (fetch falso) e o checkout REAL do "Assinar" (`iniciarCheckoutStripe`) no meio. O banco é um dublê em
 * memória do adaptador, que é borda (service_role).
 */
import { describe, expect, it, vi } from "vitest";

import type { DbDaStripePlanos, PlanoEmDolar } from "@/lib/billing/stripe/checkout";
import { urlsDeVoltaDaStripe } from "@/lib/billing/stripe/checkout";
import { criarClienteStripePlanos } from "@/lib/billing/stripe/cliente";
import { isPublicPath } from "@/lib/auth/public-paths";
import { termosDoPais, VERSAO_DOS_TERMOS_EM_INGLES } from "@/lib/legal/termos-do-pais";
import { VERSAO_DOS_TERMOS } from "@/lib/legal/versao-dos-termos";

import { ROTULO_DO_CICLO, idiomaDaEmpresa, idiomaDoNavegador } from "./apresentacao";
import { FORMATO_DO_CODIGO, hashDoCodigo, novoCodigo } from "./codigo";
import {
  LIMITE_DA_PAGINA_POR_IP,
  LIMITE_SEM_IP,
  estadoDoLink,
  pagarPeloLink,
  type DbDoLink,
  type DependenciasDoLink,
  type VendaDoLink,
} from "./link";

const ORG = "11111111-1111-4111-8111-111111111111";
const OUTRA_ORG = "44444444-4444-4444-8444-444444444444";
const CRIADOR = "22222222-2222-4222-8222-222222222222";
const LINK_ID = "55555555-5555-4555-8555-555555555555";
const PLANO_ID = "33333333-3333-4333-8333-333333333333";
const VERSAO_ANTIGA = "66666666-6666-4666-8666-666666666666";
const PLANO: PlanoEmDolar = { id: PLANO_ID, code: "pro", name: "Pro", usd: { monthly: 4900, semiannual: null, yearly: 49000 } };
// A empresa do link é dos EUA (`pais: "US"`): o texto vigente para ela é o dos Termos em inglês.
const TERMOS = VERSAO_DOS_TERMOS_EM_INGLES;
const termosVigentes = (pais: string | null) => termosDoPais(pais).versao;
const CODIGO = novoCodigo();
const REVOGADO = novoCodigo();

function resposta(status: number, corpo: unknown): Response {
  return new Response(JSON.stringify(corpo), { status, headers: { "content-type": "application/json" } });
}

function montar(over: {
  stripe?: Partial<DbDaStripePlanos>;
  db?: Partial<DbDoLink>;
  venda?: "stripe" | "asaas" | "desligada";
  limite?: (chave: string) => boolean;
  /** O e-mail que o customer já existente tem na Stripe (`GET /customers/{id}`). */
  emailNaStripe?: string | null;
  email?: () => Promise<string | null>;
  /** O e-mail de cobrança gravado no link vivo (1319). */
  emailDeCobranca?: string | null;
} = {}) {
  const fetch = vi.fn(async (url: string, _init?: RequestInit) => {
    if (url.endsWith("/customers")) return resposta(200, { id: "cus_novo" });
    if (url.includes("/customers/")) {
      return (_init?.method ?? "GET") === "GET"
        ? resposta(200, { id: "cus_existente", email: over.emailNaStripe ?? null })
        : resposta(200, { id: "cus_existente" });
    }
    return resposta(200, { id: "cs_1", url: "https://checkout.stripe.com/c/pay/cs_1" });
  });
  const cliente = criarClienteStripePlanos({ chave: "sk_test_0123456789abcdef", fetch: fetch as unknown as typeof globalThis.fetch });
  // O banco tem o hash do link vivo e o do revogado (que `resolver` não devolve: só vivo).
  const vivos = new Map([[hashDoCodigo(CODIGO), { id: LINK_ID, organizationId: ORG, criadoPor: CRIADOR, emailDeCobranca: over.emailDeCobranca ?? null }]]);
  const db: DbDoLink = {
    resolver: vi.fn(async (hash: string) => vivos.get(hash) ?? null),
    empresa: vi.fn(async (org: string) => (org === ORG ? { nome: "Gilson Realtor", pais: "US" } : null)),
    contrato: vi.fn(async () => ({ planId: PLANO_ID, planCode: "pro", cycle: "monthly" })),
    ...over.db,
  };
  const stripe: DbDaStripePlanos = {
    lerPlanoAVenda: vi.fn(async (code: string) => (code === "pro" ? PLANO : null)),
    lerContrato: vi.fn(async () => ({ stripeSubscriptionId: null, stripeEncerradaEm: null, asaasSubscriptionId: null, asaasEncerradaEm: null })),
    lerImpedimento: vi.fn(async () => null),
    lerCliente: vi.fn(async () => null),
    vincularCliente: vi.fn(async (_o: string, _m: string, c: string) => c),
    nomeDaOrganizacao: vi.fn(async () => "Gilson Realtor"),
    registrarSessaoDeCheckout: vi.fn(async () => "registrada"),
    encerrarSessaoDeCheckout: vi.fn(async () => undefined),
    ...over.stripe,
  };
  const venda = over.venda ?? "stripe";
  const limitar = vi.fn(async (chave: string, _teto: number) => (over.limite ? over.limite(chave) : true));
  const deps: DependenciasDoLink = {
    db,
    stripe,
    venda: vi.fn(async (): Promise<VendaDoLink> =>
      venda === "stripe" ? { ok: true, modo: "teste", cliente } : { ok: false, motivo: venda === "asaas" ? "provedor_diferente" : "stripe_desligada" },
    ),
    limitar,
  };
  const emailDoAdmin = vi.fn(over.email ?? (async () => "admin.antigo@gilson.com"));
  const pagar = (codigo: string, termos: string | null = TERMOS, ip = "203.0.113.9") =>
    pagarPeloLink({ ...deps, urlDoApp: "https://crm.exemplo.com", emailDoAdmin, termosVigentes }, { codigo, ip, termosAceitos: termos });
  return { deps, db, stripe, fetch, limitar, emailDoAdmin, pagar };
}

function corpos(fetch: { mock: { calls: unknown[][] } }, trecho: string): URLSearchParams[] {
  return fetch.mock.calls
    .filter(([url, init]) => String(url).includes(trecho) && (init as RequestInit | undefined)?.method === "POST")
    .map(([, init]) => new URLSearchParams(String((init as RequestInit).body)));
}

describe("código do link", () => {
  it("256 bits em base64url (43 caracteres), hash SHA-256 hex e o mesmo formato do proxy", () => {
    const c = novoCodigo();
    expect(c).toMatch(FORMATO_DO_CODIGO);
    expect(novoCodigo()).not.toBe(c);
    expect(hashDoCodigo(c)).toMatch(/^[0-9a-f]{64}$/);
    expect(hashDoCodigo(c)).not.toContain(c);
    expect(isPublicPath(`/pagar/${c}`)).toBe(true);
    expect(isPublicPath(`/pagar/${c}/checkout`)).toBe(true);
    expect(isPublicPath("/pagar/concluido")).toBe(true);
    // Nada além disso nasce público de carona.
    expect(isPublicPath(`/pagar/${c}/outra`)).toBe(false);
    expect(isPublicPath(`/pagar/${c}x`)).toBe(false);
    expect(isPublicPath("/pagar")).toBe(false);
  });
});

describe("estadoDoLink (a página)", () => {
  it("link vivo: empresa, plano e valor do contrato, lidos pelo mesmo plano à venda do checkout", async () => {
    const { deps } = montar();
    expect(await estadoDoLink(deps, { codigo: CODIGO, ip: "1.1.1.1" })).toEqual({
      tipo: "pagavel",
      empresa: "Gilson Realtor",
      pais: "US",
      plano: { code: "pro", nome: "Pro" },
      ciclo: "monthly",
      precoCents: 4900,
      moeda: "USD",
    });
  });

  it("código desconhecido, revogado e malformado dão a MESMA resposta, sem ler empresa", async () => {
    const { deps, db } = montar();
    const respostas = await Promise.all(
      [REVOGADO, novoCodigo(), "curto", "", "x".repeat(43) + "!"].map((codigo) => estadoDoLink(deps, { codigo, ip: "1.1.1.1" })),
    );
    for (const r of respostas) expect(r).toEqual({ tipo: "invalido" });
    expect(db.empresa).not.toHaveBeenCalled();
  });

  it("empresa em dia (assinatura viva ou período pago / cobrança em aberto): 'em dia', sem oferecer pagamento", async () => {
    const viva = montar({ stripe: { lerContrato: vi.fn(async () => ({ stripeSubscriptionId: "sub_1", stripeEncerradaEm: null, asaasSubscriptionId: null, asaasEncerradaEm: null })) } });
    expect((await estadoDoLink(viva.deps, { codigo: CODIGO, ip: "1" })).tipo).toBe("em_dia");
    const periodo = montar({ stripe: { lerImpedimento: vi.fn(async () => "periodo_pago_vigente") } });
    expect((await estadoDoLink(periodo.deps, { codigo: CODIGO, ip: "1" })).tipo).toBe("em_dia");
  });

  it("checkout aberto pelo próprio link (D-254) não é 'em dia': quem voltou sem pagar paga de novo", async () => {
    const aberto = montar({ stripe: { lerImpedimento: vi.fn(async () => "checkout_stripe_aberto") } });
    expect((await estadoDoLink(aberto.deps, { codigo: CODIGO, ip: "1" })).tipo).toBe("pagavel");
    expect((await aberto.pagar(CODIGO)).tipo).toBe("checkout");
    expect(aberto.stripe.registrarSessaoDeCheckout).toHaveBeenCalledWith(ORG, "teste", "cs_1", expect.any(Date), CRIADOR);
    const pago = montar({ stripe: { lerImpedimento: vi.fn(async () => "checkout_stripe_pago") } });
    expect((await estadoDoLink(pago.deps, { codigo: CODIGO, ip: "1" })).tipo).toBe("em_dia");
  });

  it("empresa do Asaas ou Stripe desligada: indisponível, com o motivo", async () => {
    expect(await estadoDoLink(montar({ venda: "asaas" }).deps, { codigo: CODIGO, ip: "1" })).toMatchObject({ tipo: "indisponivel", motivo: "provedor_diferente" });
    expect(await estadoDoLink(montar({ venda: "desligada" }).deps, { codigo: CODIGO, ip: "1" })).toMatchObject({ tipo: "indisponivel", motivo: "stripe_desligada" });
  });

  it("plano sob medida (fora da venda) ou sem preço em dólar: indisponível sem_plano", async () => {
    const sobMedida = montar({ db: { contrato: vi.fn(async () => ({ planId: VERSAO_ANTIGA, planCode: "sob_medida", cycle: "monthly" })) } });
    expect(await estadoDoLink(sobMedida.deps, { codigo: CODIGO, ip: "1" })).toMatchObject({ tipo: "indisponivel", motivo: "sem_plano" });
    const semContrato = montar({ db: { contrato: vi.fn(async () => null) } });
    expect(await estadoDoLink(semContrato.deps, { codigo: CODIGO, ip: "1" })).toMatchObject({ tipo: "indisponivel", motivo: "sem_plano" });
  });

  it("cobra a VERSÃO do contrato: versão antiga do mesmo code (a ativa é outra) dá sem_plano, sem checkout", async () => {
    const antiga = montar({ db: { contrato: vi.fn(async () => ({ planId: VERSAO_ANTIGA, planCode: "pro", cycle: "monthly" })) } });
    expect(await estadoDoLink(antiga.deps, { codigo: CODIGO, ip: "1" })).toMatchObject({ tipo: "indisponivel", motivo: "sem_plano" });
    expect(await antiga.pagar(CODIGO)).toEqual({ tipo: "voltar" });
    expect(antiga.fetch).not.toHaveBeenCalled();
  });

  it("versão do contrato sem preço em USD em ciclo nenhum: sem_plano", async () => {
    const semUsd = montar({
      stripe: { lerPlanoAVenda: vi.fn(async () => ({ ...PLANO, usd: { monthly: null, semiannual: null, yearly: null } })) },
    });
    expect(await estadoDoLink(semUsd.deps, { codigo: CODIGO, ip: "1" })).toMatchObject({ tipo: "indisponivel", motivo: "sem_plano" });
  });

  it("ciclo semestral sem preço em dólar cai no mensal; anual usa o anual", async () => {
    const semestral = montar({ db: { contrato: vi.fn(async () => ({ planId: PLANO_ID, planCode: "pro", cycle: "semiannual" })) } });
    expect(await estadoDoLink(semestral.deps, { codigo: CODIGO, ip: "1" })).toMatchObject({ ciclo: "monthly", precoCents: 4900 });
    const anual = montar({ db: { contrato: vi.fn(async () => ({ planId: PLANO_ID, planCode: "pro", cycle: "yearly" })) } });
    expect(await estadoDoLink(anual.deps, { codigo: CODIGO, ip: "1" })).toMatchObject({ ciclo: "yearly", precoCents: 49000 });
  });

  it("sem IP confiável: balde próprio `sem-ip` com teto ALTO, não o teto de 30 de um IP", async () => {
    const pagina = montar();
    await estadoDoLink(pagina.deps, { codigo: CODIGO, ip: null });
    expect(pagina.limitar).toHaveBeenCalledWith("pagar-link:sem-ip", LIMITE_SEM_IP);
    expect(LIMITE_SEM_IP).toBeGreaterThanOrEqual(300);
    const comIp = montar();
    await estadoDoLink(comIp.deps, { codigo: CODIGO, ip: "203.0.113.9" });
    expect(comIp.limitar).toHaveBeenCalledWith("pagar-link:203.0.113.9", LIMITE_DA_PAGINA_POR_IP);
    const botao = montar();
    await pagarPeloLink(
      { ...botao.deps, urlDoApp: "https://crm.exemplo.com", emailDoAdmin: async () => "a@b.com", termosVigentes },
      { codigo: CODIGO, ip: null, termosAceitos: TERMOS },
    );
    expect(botao.limitar).toHaveBeenCalledWith("pagar-link-checkout:sem-ip", LIMITE_SEM_IP);
  });

  it("limite por IP vem ANTES de qualquer leitura", async () => {
    const { deps, db } = montar({ limite: (chave) => chave !== "pagar-link:9.9.9.9" });
    expect(await estadoDoLink(deps, { codigo: CODIGO, ip: "9.9.9.9" })).toEqual({ tipo: "limitado" });
    expect(db.resolver).not.toHaveBeenCalled();
  });
});

describe("pagarPeloLink (o botão Pagar)", () => {
  it("cria o Checkout com a organização do LINK, o e-mail do admin mais antigo da empresa e a volta pública", async () => {
    const { pagar, fetch, emailDoAdmin, stripe } = montar();
    const r = await pagar(CODIGO);
    expect(r).toMatchObject({
      tipo: "checkout",
      url: "https://checkout.stripe.com/c/pay/cs_1",
      organizationId: ORG,
      linkId: LINK_ID,
      planCode: "pro",
      ciclo: "monthly",
      termosVersao: VERSAO_DOS_TERMOS_EM_INGLES,
    });
    expect(emailDoAdmin).toHaveBeenCalledWith(ORG);
    const [cliente] = corpos(fetch, "/customers");
    expect(cliente!.get("metadata[organization_id]")).toBe(ORG);
    const [comEmail] = corpos(fetch, "/customers/cus_novo");
    expect(comEmail!.get("email")).toBe("admin.antigo@gilson.com");
    const [sessao] = corpos(fetch, "/checkout/sessions");
    expect(sessao!.get("metadata[organization_id]")).toBe(ORG);
    expect(sessao!.get("client_reference_id")).toBe(ORG);
    expect(sessao!.get("line_items[0][price_data][unit_amount]")).toBe("4900");
    expect(sessao!.get("success_url")).toBe("https://crm.exemplo.com/pagar/concluido?r=ok");
    expect(sessao!.get("cancel_url")).toBe("https://crm.exemplo.com/pagar/concluido?r=cancelado");
    // O ator do vínculo do customer é quem gerou o link.
    expect(stripe.vincularCliente).toHaveBeenCalledWith(ORG, "teste", "cus_novo", CRIADOR);
    // O código e o hash nunca vão à Stripe.
    const tudo = fetch.mock.calls.map(([u, i]) => `${String(u)} ${String((i as RequestInit).body)}`).join("\n");
    expect(tudo).not.toContain(CODIGO);
    expect(tudo).not.toContain(hashDoCodigo(CODIGO));
  });

  it("customer que já tem e-mail na Stripe: lê antes e NÃO sobrescreve", async () => {
    const { pagar, fetch } = montar({ stripe: { lerCliente: vi.fn(async () => "cus_existente") }, emailNaStripe: "financeiro@gilson.com" });
    expect((await pagar(CODIGO)).tipo).toBe("checkout");
    expect(corpos(fetch, "/customers/cus_existente")).toHaveLength(0);
    expect(fetch.mock.calls.some(([u, i]) => String(u).includes("/customers/cus_existente") && (i?.method ?? "GET") === "GET")).toBe(true);
  });

  it("customer que já existia sem e-mail ganha o do admin, para o Checkout não pedir o de quem abriu", async () => {
    const { pagar, fetch } = montar({ stripe: { lerCliente: vi.fn(async () => "cus_existente") } });
    expect((await pagar(CODIGO)).tipo).toBe("checkout");
    const [atualizado] = corpos(fetch, "/customers/cus_existente");
    expect(atualizado!.get("email")).toBe("admin.antigo@gilson.com");
  });

  it("dois cliques na mesma janela mandam a MESMA chave de idempotência (a Stripe devolve a mesma sessão)", async () => {
    const { pagar, fetch } = montar();
    await pagar(CODIGO);
    await pagar(CODIGO);
    const chaves = fetch.mock.calls
      .filter(([u]) => String(u).includes("/checkout/sessions"))
      .map(([, i]) => ((i as RequestInit).headers as Record<string, string>)["idempotency-key"]);
    expect(chaves).toHaveLength(2);
    expect(chaves[0]).toBe(chaves[1]);
    expect(chaves[0]).toContain(LINK_ID);
    expect(chaves[0]).not.toContain(CODIGO);
  });

  it("código inválido ou revogado: volta à página, sem Stripe e sem ler e-mail", async () => {
    for (const codigo of [REVOGADO, novoCodigo()]) {
      const { pagar, fetch, emailDoAdmin } = montar();
      expect(await pagar(codigo)).toEqual({ tipo: "voltar" });
      expect(fetch).not.toHaveBeenCalled();
      expect(emailDoAdmin).not.toHaveBeenCalled();
    }
  });

  it("empresa em dia: não cria checkout", async () => {
    const { pagar, fetch } = montar({ stripe: { lerContrato: vi.fn(async () => ({ stripeSubscriptionId: "sub_1", stripeEncerradaEm: null, asaasSubscriptionId: null, asaasEncerradaEm: null })) } });
    expect(await pagar(CODIGO)).toEqual({ tipo: "voltar" });
    expect(fetch).not.toHaveBeenCalled();
  });

  it("sem aceite dos Termos vigentes: não cria checkout", async () => {
    // A versão em português é vigente, mas não para a empresa dos EUA: ela aceita o texto em inglês e só ele.
    for (const termos of [null, "2020-01-01", VERSAO_DOS_TERMOS]) {
      const { pagar, fetch } = montar();
      expect(await pagar(CODIGO, termos)).toEqual({ tipo: "termos" });
      expect(fetch).not.toHaveBeenCalled();
    }
  });

  it("limite por IP e por organização barram antes da Stripe", async () => {
    const porIp = montar({ limite: (c) => !c.startsWith("pagar-link-checkout:") });
    expect(await porIp.pagar(CODIGO)).toEqual({ tipo: "limitado" });
    expect(porIp.db.resolver).not.toHaveBeenCalled();
    const porOrg = montar({ limite: (c) => c !== `pagar-link-checkout-org:${ORG}` });
    expect(await porOrg.pagar(CODIGO)).toEqual({ tipo: "limitado" });
    expect(porOrg.fetch).not.toHaveBeenCalled();
  });

  it("empresa sem admin com e-mail: sem_admin, sem Stripe", async () => {
    const { pagar, fetch } = montar({ email: async () => null });
    expect(await pagar(CODIGO)).toEqual({ tipo: "sem_admin", organizationId: ORG });
    expect(fetch).not.toHaveBeenCalled();
  });

  it("e-mail de cobrança do link ganha do admin: vai à Stripe e o do admin nem é lido", async () => {
    const { pagar, fetch, emailDoAdmin } = montar({ emailDeCobranca: "financeiro@cliente.com" });
    expect((await pagar(CODIGO)).tipo).toBe("checkout");
    expect(emailDoAdmin).not.toHaveBeenCalled();
    expect(corpos(fetch, "/customers/cus_novo")[0]!.get("email")).toBe("financeiro@cliente.com");
  });

  it("empresa sem administrador, mas com e-mail de cobrança no link: o pagamento abre", async () => {
    const { pagar } = montar({ emailDeCobranca: "financeiro@cliente.com", email: async () => null });
    expect((await pagar(CODIGO)).tipo).toBe("checkout");
  });

  it("e-mail de cobrança escolhido substitui o que o customer já tem na Stripe", async () => {
    const { pagar, fetch } = montar({
      stripe: { lerCliente: vi.fn(async () => "cus_existente") },
      emailNaStripe: "antigo@cliente.com",
      emailDeCobranca: "financeiro@cliente.com",
    });
    expect((await pagar(CODIGO)).tipo).toBe("checkout");
    expect(corpos(fetch, "/customers/cus_existente").map((c) => c.get("email"))).toEqual(["financeiro@cliente.com"]);
  });

  it("leitura do e-mail do admin que falha: erro_interno, sem Stripe", async () => {
    const { pagar, fetch } = montar({ email: async () => { throw new Error("x"); } });
    expect(await pagar(CODIGO)).toEqual({ tipo: "recusado", codigo: "erro_interno" });
    expect(fetch).not.toHaveBeenCalled();
  });

  it("o link de uma empresa nunca cobra outra: a organização do checkout é a do hash", async () => {
    const { pagar, fetch, db } = montar({
      db: { empresa: vi.fn(async (org: string) => (org === ORG || org === OUTRA_ORG ? { nome: "x", pais: "US" } : null)) },
    });
    await pagar(CODIGO);
    expect(db.empresa).toHaveBeenCalledWith(ORG);
    expect(JSON.stringify(fetch.mock.calls)).not.toContain(OUTRA_ORG);
  });
});

describe("apresentação", () => {
  it("idioma pelo país da empresa (EUA → inglês, Brasil → português) e pelo navegador sem empresa", () => {
    expect(idiomaDaEmpresa("US")).toBe("en");
    expect(idiomaDaEmpresa("BR")).toBe("pt-BR");
    expect(idiomaDaEmpresa(null)).toBe("pt-BR");
    expect(idiomaDoNavegador("en-US,en;q=0.9")).toBe("en");
    expect(idiomaDoNavegador(null)).toBe("pt-BR");
    expect(Object.keys(ROTULO_DO_CICLO).sort()).toEqual(["monthly", "semiannual", "yearly"]);
  });

  it("a volta do link é a página pública, não a ponte de Configurações", () => {
    expect(urlsDeVoltaDaStripe("https://crm.exemplo.com/", "link")).toMatchObject({
      sucesso: "https://crm.exemplo.com/pagar/concluido?r=ok",
      cancelado: "https://crm.exemplo.com/pagar/concluido?r=cancelado",
    });
  });
});
