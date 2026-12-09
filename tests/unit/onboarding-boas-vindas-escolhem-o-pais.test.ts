/**
 * As boas-vindas do onboarding perguntam o PAÍS, já marcado com o palpite do cadastro, porque é ele
 * que decide a moeda da assinatura (Estados Unidos pela Stripe, em dólar; o resto pelo Asaas, em
 * real). Ao salvar:
 *
 *  - o país vale só se estiver em `paisesOferecidos` (Zod);
 *  - só a TROCA de verdade mexe em país e moeda (nulo e BR são o mesmo);
 *  - a moeda sai do país (`moedaDoPais`, o mesmo mapa do nascimento, mais o Brasil);
 *  - a troca passa pela trava de Configurações › Empresa: empresa com assinatura viva, período
 *    pago ou cobrança em aberto não troca de país, e nada é gravado;
 *  - país e moeda vão no MESMO patch das boas-vindas (a guarda `soNoWizard` vale para eles).
 *
 * O dublê é do Supabase (devolve o país atual e o que `fn_billing_impedimento_de_troca_de_gateway`
 * diria) e da fronteira de escrita do onboarding (`patchOnboardingState`, que tem testes próprios).
 * A trava, a validação e a moeda rodam de verdade.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  patches: [] as Array<{ patch: Record<string, unknown>; extra: Record<string, unknown> | undefined }>,
  auditadas: [] as Array<Record<string, unknown>>,
  rpcs: [] as string[],
  estado: {
    country: null as string | null,
    impedimento: null as string | null,
    onboardedAt: null as string | null,
    erroNoImpedimento: false,
  },
}));

vi.mock("next/navigation", () => ({
  redirect: (destino: string) => {
    throw new Error(`NEXT_REDIRECT:${destino}`);
  },
}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/audit", () => ({
  audit: vi.fn(async (e: Record<string, unknown>) => {
    h.auditadas.push(e);
  }),
}));
vi.mock("@/app/actions/onboarding/_shared", () => ({
  OnboardingError: class OnboardingError extends Error {
    code = "db_error";
  },
  requireOnboardingCtx: vi.fn(async () => ({ userId: "u1", orgId: "o1" })),
  patchOnboardingState: vi.fn(
    async (_org: string, patch: Record<string, unknown>, extra?: Record<string, unknown>) => {
      h.patches.push({ patch, extra });
    },
  ),
}));
vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => ({
    from: (tabela: string) => ({
      select: () => ({
        eq: (_c: string, valor: string) => ({
          maybeSingle: async () =>
            tabela === "organizations" && valor === "o1"
              ? { data: { country: h.estado.country, onboarded_at: h.estado.onboardedAt }, error: null }
              : { data: null, error: null },
        }),
      }),
    }),
    rpc: (nome: string) => {
      h.rpcs.push(nome);
      if (nome !== "fn_billing_impedimento_de_troca_de_gateway") return Promise.resolve({ data: null, error: null });
      return Promise.resolve(
        h.estado.erroNoImpedimento ? { data: null, error: { code: "500" } } : { data: h.estado.impedimento, error: null },
      );
    },
  }),
}));

import { acceptWelcome } from "@/app/actions/onboarding/acceptWelcome";
import { moedaDoPais } from "@/lib/auth/perfil-da-empresa-nova";

function formulario(country?: string) {
  const form = new FormData();
  form.set("display_name", "Minha Loja");
  form.set("timezone", "America/Sao_Paulo");
  if (country !== undefined) form.set("country", country);
  return form;
}

async function salvar(country?: string) {
  try {
    return await acceptWelcome(formulario(country));
  } catch (err) {
    if (err instanceof Error && err.message === "NEXT_REDIRECT:/onboarding") return "redirect";
    if (err instanceof Error && err.message === "NEXT_REDIRECT:/app/inbox") return "inbox";
    throw err;
  }
}

beforeEach(() => {
  h.patches.length = 0;
  h.auditadas.length = 0;
  h.rpcs.length = 0;
  h.estado = { country: null, impedimento: null, onboardedAt: null, erroNoImpedimento: false };
});

describe("boas-vindas: o país escolhido define país e moeda da empresa", () => {
  it("sem o campo (aba aberta antes do deploy): grava só nome e fuso, sem tocar no país", async () => {
    expect(await salvar()).toBe("redirect");
    expect(h.patches[0]!.extra).toEqual({ display_name: "Minha Loja", timezone: "America/Sao_Paulo" });
    expect(h.rpcs).toEqual([]);
  });

  it("empresa nascida sem país escolhe Estados Unidos: país US e moeda USD no mesmo patch, auditados", async () => {
    expect(await salvar("US")).toBe("redirect");
    expect(h.patches[0]!.extra).toEqual({
      display_name: "Minha Loja",
      timezone: "America/Sao_Paulo",
      country: "US",
      currency: "USD",
    });
    expect(h.rpcs).toContain("fn_billing_impedimento_de_troca_de_gateway");
    expect(h.auditadas[0]!.metadata).toMatchObject({ country: "US", currency: "USD" });
  });

  it("empresa nascida nos Estados Unidos volta ao Brasil: a moeda volta ao real", async () => {
    h.estado.country = "US";
    expect(await salvar("BR")).toBe("redirect");
    expect(h.patches[0]!.extra).toMatchObject({ country: "BR", currency: "BRL" });
  });

  it("Portugal leva o euro", async () => {
    expect(await salvar("PT")).toBe("redirect");
    expect(h.patches[0]!.extra).toMatchObject({ country: "PT", currency: "EUR" });
  });

  it("código em minúsculas é aceito e normalizado", async () => {
    expect(await salvar("us")).toBe("redirect");
    expect(h.patches[0]!.extra).toMatchObject({ country: "US", currency: "USD" });
  });

  it("o mesmo país (nulo e BR são iguais): não consulta a trava nem regrava país e moeda", async () => {
    h.estado = { ...h.estado, country: null, impedimento: "assinatura_viva" };
    expect(await salvar("BR")).toBe("redirect");
    expect(h.patches[0]!.extra).toEqual({ display_name: "Minha Loja", timezone: "America/Sao_Paulo" });
    expect(h.rpcs).toEqual([]);
    expect(h.auditadas[0]!.metadata).not.toHaveProperty("country");
  });

  it.each(["assinatura_viva", "periodo_pago_vigente", "pedido_de_assinatura_aberto"])(
    "%s: a troca é recusada com o código da trava, e nada é gravado",
    async (impedimento) => {
      h.estado = { ...h.estado, country: "US", impedimento };
      expect(await salvar("BR")).toEqual({ ok: false, error: "pais_com_assinatura_viva" });
      expect(h.patches).toEqual([]);
      expect(h.auditadas).toEqual([]);
    },
  );

  it("leitura da trava que falha: db_error, e nada é gravado (nunca troca às cegas)", async () => {
    h.estado = { ...h.estado, country: "US", erroNoImpedimento: true };
    expect(await salvar("BR")).toMatchObject({ ok: false, error: "db_error" });
    expect(h.patches).toEqual([]);
    expect(h.auditadas).toEqual([]);
  });

  it("empresa já configurada (aba antiga): vai para a caixa de entrada ANTES da trava, sem aviso de país", async () => {
    h.estado = { ...h.estado, country: "US", impedimento: "assinatura_viva", onboardedAt: "2026-01-01T00:00:00Z" };
    expect(await salvar("BR")).toBe("inbox");
    expect(h.rpcs).toEqual([]);
    expect(h.patches).toEqual([]);
  });

  it("país fora da lista oferecida é recusado pelo Zod, e nada é gravado", async () => {
    const r = await salvar("ZZ");
    expect(r).toMatchObject({ ok: false, error: "invalid_input" });
    expect(h.patches).toEqual([]);
    expect(h.rpcs).toEqual([]);
  });
});

describe("moedaDoPais", () => {
  it("usa o mapa do nascimento e acrescenta o Brasil", () => {
    expect(moedaDoPais("US")).toBe("USD");
    expect(moedaDoPais("PT")).toBe("EUR");
    expect(moedaDoPais("MX")).toBe("MXN");
    expect(moedaDoPais("br")).toBe("BRL");
  });

  it("país sem moeda servida, vazio ou nulo: undefined (quem chama não toca na moeda)", () => {
    expect(moedaDoPais("JP")).toBeUndefined();
    expect(moedaDoPais("")).toBeUndefined();
    expect(moedaDoPais(null)).toBeUndefined();
  });
});
