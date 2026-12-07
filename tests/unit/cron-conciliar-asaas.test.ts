import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * A CONCILIAÇÃO DIÁRIA DO ASAAS (fase F5, Tarefa 16).
 *
 * O que se prova:
 *   - sem o segredo do cron: 403, e a conciliação nem é chamada;
 *   - com o segredo: monta as dependências, chama `conciliarAsaas` e devolve
 *     o resumo;
 *   - resumo com falhas ou webhook interrompido sai no log como `warn`;
 *     rodada limpa sai como `info`;
 *   - `configDoAsaas()` lançando (ASAAS_ENABLED com base/chave incoerentes):
 *     a resposta HTTP traz uma frase fixa, o texto do erro nunca aparece no
 *     corpo, só no `log.error`;
 *   - o cron sem segredo dá 403 (mesmo contrato dos demais).
 *
 * Molde de `tests/unit/cron-processar-eventos-asaas.test.ts`.
 */

const SEGREDO = "segredo-da-conciliacao-asaas";

const conciliar = vi.fn();
const info = vi.fn();
const warn = vi.fn();
const error = vi.fn();

// O passo da Stripe (lib/billing/stripe/conciliar-instalacao.ts) roda DE VERDADE: sem chave fica desligado; os
// casos da Stripe ligam a chave e trocam só o cliente HTTP (fetch) e o banco (rpc do admin).
const ENV = vi.hoisted(() => ({
  INTERNAL_CRON_SECRET: "segredo-da-conciliacao-asaas",
  INTERNAL_SECRET: "",
  STRIPE_PLANOS_ENABLED: false,
  STRIPE_PLANOS_SECRET_KEY: "",
  STRIPE_PLANOS_WEBHOOK_SECRET: "",
}));
vi.mock("@/lib/env", () => ({ env: ENV }));

const auditar = vi.fn();
let espiaoDoTimeout: { mockRestore: () => void } | undefined;
vi.mock("@/lib/audit", () => ({ audit: (...a: unknown[]) => auditar(...a) }));

/** O banco do passo da Stripe: dois contratos com o pedido de cancelamento pendente. */
const rpc = vi.fn(async (nome: string, _args: unknown) => {
  if (nome === "fn_billing_stripe_cancelamentos_pendentes") {
    return {
      data: [
        { organization_id: "11111111-1111-4111-8111-111111111111", stripe_subscription_id: "sub_lenta1" },
        { organization_id: "22222222-2222-4222-8222-222222222222", stripe_subscription_id: "sub_lenta2" },
      ],
      error: null,
    };
  }
  if (nome === "fn_billing_stripe_registrar_falha_de_cancelamento") return { data: 1, error: null };
  return { data: null, error: { code: "XX000" } };
});

vi.mock("@/lib/logger", () => ({
  logger: {
    info: (...a: unknown[]) => info(...a),
    warn: (...a: unknown[]) => warn(...a),
    error: (...a: unknown[]) => error(...a),
    debug: vi.fn(),
  },
}));

vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => ({ marcador: "admin-client-fake", rpc: (nome: string, args: unknown) => rpc(nome, args) }),
}));

const CONFIG_FAKE = {
  habilitado: true,
  baseUrl: "https://api-sandbox.asaas.com/v3",
  apiKey: "$aact_hmlg_fake",
  webhookToken: "token-fake",
  webhookId: "",
  ambiente: "sandbox" as const,
};

let configDeveLancar = false;

vi.mock("@/lib/billing/asaas/config", () => ({
  configDoAsaas: () => {
    if (configDeveLancar) {
      throw new Error("ASAAS_API_KEY e ASAAS_BASE_URL apontam para ambientes diferentes");
    }
    return CONFIG_FAKE;
  },
}));

vi.mock("@/lib/billing/asaas/cliente", () => ({
  criarClienteAsaas: (args: unknown) => ({ marcador: "asaas-client-fake", args }),
}));

vi.mock("@/lib/billing/asaas/conciliar", () => ({
  criarDbConciliarAsaasSobre: (admin: unknown) => ({ admin, marcador: "db-fake" }),
  conciliarAsaas: (...a: unknown[]) => conciliar(...a),
}));

import { GET } from "@/app/api/v1/cron/conciliar-asaas/route";

const RESUMO_LIMPO = {
  habilitado: true,
  pedidosAnalisados: 0,
  assinaturasAnalisadas: 0,
  eventosSinteticos: 0,
  pedidosMarcadosInconclusivo: 0,
  semCobrancaEncontrada: 0,
  cobrancasRemovidas: 0,
  falhas: 0,
  podados: 0,
  webhookInterrompido: false,
  cortadoPeloTetoDeGets: false,
  contadores: {
    pendenteHaMaisDeUmaHora: 0,
    erroUltimas24h: 0,
    divergenteUltimas24h: 0,
    semVinculoUltimas24h: 0,
    semEventoHa3DiasComAssinaturaAtiva: 0,
  },
};

function chamar(segredo = SEGREDO): Promise<Response> {
  return GET(
    new NextRequest("http://local/api/v1/cron/conciliar-asaas", {
      headers: segredo ? { authorization: `Bearer ${segredo}` } : {},
    }),
  );
}

beforeEach(() => {
  conciliar.mockReset();
  rpc.mockClear();
  auditar.mockReset();
  ENV.STRIPE_PLANOS_SECRET_KEY = "";
  vi.unstubAllGlobals();
  espiaoDoTimeout?.mockRestore();
  espiaoDoTimeout = undefined;
  vi.useRealTimers();
  info.mockReset();
  warn.mockReset();
  error.mockReset();
  configDeveLancar = false;
});

describe("GET /api/v1/cron/conciliar-asaas", () => {
  it("sem o segredo: 403, e a conciliação nem é chamada", async () => {
    const res = await chamar("");
    expect(res.status).toBe(403);
    expect(conciliar).not.toHaveBeenCalled();
  });

  it("com o segredo, rodada limpa: 200, devolve o resumo, sai como info, sem warn", async () => {
    conciliar.mockResolvedValue(RESUMO_LIMPO);
    const res = await chamar();
    expect(res.status).toBe(200);
    const corpo = (await res.json()) as { data: typeof RESUMO_LIMPO };
    expect(corpo.data).toEqual(RESUMO_LIMPO);
    expect(conciliar).toHaveBeenCalledTimes(1);
    expect(info).toHaveBeenCalledTimes(1);
    expect(warn).not.toHaveBeenCalled();
  });

  it("rodada com falhas: devolve o resumo, sai como warn", async () => {
    const resumo = { ...RESUMO_LIMPO, falhas: 2 };
    conciliar.mockResolvedValue(resumo);
    const res = await chamar();
    expect(res.status).toBe(200);
    const corpo = (await res.json()) as { data: typeof resumo };
    expect(corpo.data).toEqual(resumo);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0]?.[1]).toMatchObject({ falhas: 2 });
    expect(info).not.toHaveBeenCalled();
  });

  it("webhook interrompido: rodada sem falhas ainda sai como warn", async () => {
    const resumo = { ...RESUMO_LIMPO, webhookInterrompido: true };
    conciliar.mockResolvedValue(resumo);
    const res = await chamar();
    expect(res.status).toBe(200);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0]?.[1]).toMatchObject({ webhookInterrompido: true });
    expect(info).not.toHaveBeenCalled();
  });

  it("configDoAsaas() lança (base/chave incoerentes): resposta com frase fixa, texto do erro só no log", async () => {
    configDeveLancar = true;
    const res = await chamar();
    expect(res.status).toBe(500);
    const corpo = (await res.json()) as { error: { code: string; message: string } };
    expect(corpo.error.message).toBe("Falha ao conciliar as cobranças do Asaas.");
    expect(corpo.error.message).not.toMatch(/ASAAS_API_KEY/);
    expect(conciliar).not.toHaveBeenCalled();
    expect(warn).not.toHaveBeenCalled();
    expect(error).toHaveBeenCalledTimes(1);
    expect(error.mock.calls[0]?.[1]).toMatchObject({
      error: expect.stringContaining("ASAAS_API_KEY"),
    });
  });

  it("erro da conciliação: resposta com frase fixa, texto do erro só no log", async () => {
    conciliar.mockRejectedValue(new Error("fn_billing_asaas_podar_eventos: relation fantasma não existe"));
    const res = await chamar();
    expect(res.status).toBe(500);
    const corpo = (await res.json()) as { error: { code: string; message: string } };
    expect(corpo.error.message).toBe("Falha ao conciliar as cobranças do Asaas.");
    expect(corpo.error.message).not.toMatch(/relation fantasma/);
    expect(error).toHaveBeenCalledTimes(1);
  });

  it("sem a chave da Stripe: o passo não toca banco nem rede", async () => {
    conciliar.mockResolvedValue(RESUMO_LIMPO);
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    expect((await chamar()).status).toBe(200);
    expect(rpc).not.toHaveBeenCalled();
    expect(fetch).not.toHaveBeenCalled();
    expect(conciliar).toHaveBeenCalledTimes(1);
  });

  it("Stripe lenta: cada chamada leva no máximo 15 s, o passo para no orçamento dele (40 s) e o Asaas roda depois", async () => {
    ENV.STRIPE_PLANOS_SECRET_KEY = "sk_test_conciliacao";
    conciliar.mockResolvedValue(RESUMO_LIMPO);
    // Três contratos pendentes nesta rodada (o padrão do banco falso tem dois).
    rpc.mockImplementationOnce(async () => ({
      data: [
        { organization_id: "11111111-1111-4111-8111-111111111111", stripe_subscription_id: "sub_lenta1" },
        { organization_id: "22222222-2222-4222-8222-222222222222", stripe_subscription_id: "sub_lenta2" },
        { organization_id: "33333333-3333-4333-8333-333333333333", stripe_subscription_id: "sub_lenta3" },
      ],
      error: null,
    }));
    vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-12-04T04:30:00Z") });
    const inicio = Date.now();
    // Cada GET levaria 30 s: a chamada dura o menor entre isso e o limite que o cliente pôs no sinal
    // (AbortSignal.timeout), e cai por tempo esgotado.
    const limites: number[] = [];
    const timeoutReal = AbortSignal.timeout.bind(AbortSignal);
    espiaoDoTimeout = vi.spyOn(AbortSignal, "timeout").mockImplementation((ms: number) => {
      limites.push(ms);
      return timeoutReal(ms);
    });
    const fetch = vi.fn(async (_url: string, _init: RequestInit) => {
      vi.setSystemTime(Date.now() + Math.min(30_000, limites.at(-1) ?? 30_000));
      throw new DOMException("tempo esgotado", "TimeoutError");
    });
    vi.stubGlobal("fetch", fetch);

    const res = await chamar();
    expect(res.status).toBe(200);
    expect(((await res.json()) as { data: unknown }).data).toEqual(RESUMO_LIMPO);
    // 1ª e 2ª assinaturas: estouram o teto de 15 s e viram falha registrada; 3ª: começa com 10 s de prazo e é
    // cortada pelo orçamento (sem registro); nenhuma 4ª chamada nem nova tentativa.
    expect(fetch).toHaveBeenCalledTimes(3);
    expect(limites).toEqual([15_000, 15_000, 10_000]);
    expect(Date.now() - inicio).toBeLessThanOrEqual(40_000);
    expect(rpc.mock.calls.filter((c) => c[0] === "fn_billing_stripe_registrar_falha_de_cancelamento").map((c) => c[1])).toEqual([
      { p_org: "11111111-1111-4111-8111-111111111111", p_sub: "sub_lenta1" },
      { p_org: "22222222-2222-4222-8222-222222222222", p_sub: "sub_lenta2" },
    ]);
    expect(conciliar).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls.find((c) => c[0] === "[conciliar-stripe] rodada com pendência")?.[1]).toMatchObject({
      analisados: 3,
      falhas: 2,
      cortadoPeloTempo: true,
    });
  });

  it("Stripe que lança (cliente HTTP quebrado) e banco que falha: o passo não derruba o Asaas", async () => {
    ENV.STRIPE_PLANOS_SECRET_KEY = "sk_test_conciliacao";
    conciliar.mockResolvedValue(RESUMO_LIMPO);
    vi.stubGlobal("fetch", () => {
      throw new TypeError("fetch quebrado");
    });
    rpc.mockImplementationOnce(async () => {
      throw new Error("banco fora");
    });
    const res = await chamar();
    expect(res.status).toBe(200);
    expect(((await res.json()) as { data: unknown }).data).toEqual(RESUMO_LIMPO);
    expect(conciliar).toHaveBeenCalledTimes(1);
  });
});
