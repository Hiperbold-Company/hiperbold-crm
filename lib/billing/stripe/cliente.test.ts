/**
 * Portal de cobrança dos planos (D-253): toda sessão leva a configuração fixa SEM troca de plano
 * (`subscription_update` desligado), achada pela marca ou criada pelo código. Mede pelo cliente real,
 * com o `fetch` injetado no lugar da rede.
 */
import { describe, expect, it, vi } from "vitest";

import { criarClienteStripePlanos, ErroDaStripePlanos, MARCA_DO_PORTAL } from "./cliente";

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
