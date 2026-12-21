/**
 * D-133: o aceite do onboarding guarda QUAL versão dos Termos de Uso foi aceita, além da data. A
 * versão é a do servidor, nunca texto vindo do formulário, e a do texto que vale para o país
 * (`termosDoPais`): Estados Unidos, o inglês; os demais, o português. Sem país no formulário, vale o
 * da organização, lido no servidor.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  patches: [] as Array<Record<string, unknown>>,
  auditadas: [] as Array<Record<string, unknown>>,
  paisDaOrg: null as string | null,
  leituraFalha: false,
}));

// A leitura do país da organização (só quando o formulário não traz país).
vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => ({
    from: () => ({
      select: () => ({
        eq: () => ({
          maybeSingle: async () =>
            h.leituraFalha ? { data: null, error: { message: "falhou" } } : { data: { country: h.paisDaOrg }, error: null },
        }),
      }),
    }),
  }),
}));
// Com país no formulário, a troca é decidida em `troca-de-pais` (coberta nos testes dela): aqui, sem troca.
vi.mock("@/lib/onboarding/troca-de-pais", () => ({
  decidirTrocaDePaisNoOnboarding: vi.fn(async () => ({ ok: true, troca: null })),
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
  patchOnboardingState: vi.fn(async (_org: string, patch: Record<string, unknown>) => {
    h.patches.push(patch);
  }),
}));

import { acceptWelcome } from "@/app/actions/onboarding/acceptWelcome";
import { VERSAO_DOS_TERMOS } from "@/lib/legal/versao-dos-termos";
import { VERSAO_DOS_TERMOS_EM_INGLES } from "@/lib/legal/termos-do-pais";

beforeEach(() => {
  h.patches.length = 0;
  h.auditadas.length = 0;
  h.paisDaOrg = null;
  h.leituraFalha = false;
});

function formulario(country?: string): FormData {
  const form = new FormData();
  form.set("display_name", "Minha Loja");
  form.set("timezone", "America/Sao_Paulo");
  form.set("terms_version", "1999-01-01");
  if (country) form.set("country", country);
  return form;
}

async function versaoGravada(form: FormData): Promise<{ estado: unknown; auditoria: unknown }> {
  await expect(acceptWelcome(form)).rejects.toThrow("NEXT_REDIRECT:/onboarding");
  return {
    estado: (h.patches[0]!.welcome as Record<string, unknown>).terms_version,
    auditoria: (h.auditadas[0]!.metadata as Record<string, unknown>).terms_version,
  };
}

describe("acceptWelcome grava a versão dos Termos aceita", () => {
  it("no estado do onboarding e na auditoria, com a versão do servidor", async () => {
    const form = new FormData();
    form.set("display_name", "Minha Loja");
    form.set("timezone", "America/Sao_Paulo");
    form.set("terms_version", "1999-01-01");

    await expect(acceptWelcome(form)).rejects.toThrow("NEXT_REDIRECT:/onboarding");

    const welcome = h.patches[0]!.welcome as Record<string, unknown>;
    expect(welcome.terms_version).toBe(VERSAO_DOS_TERMOS);
    expect(typeof welcome.accepted_at).toBe("string");
    expect((h.auditadas[0]!.metadata as Record<string, unknown>).terms_version).toBe(VERSAO_DOS_TERMOS);
  });

  it("país Estados Unidos no formulário: grava a versão do texto em inglês", async () => {
    expect(await versaoGravada(formulario("US"))).toEqual({ estado: VERSAO_DOS_TERMOS_EM_INGLES, auditoria: VERSAO_DOS_TERMOS_EM_INGLES });
  });

  it("Brasil no formulário, mesmo com a empresa ainda nos EUA: grava a versão em português", async () => {
    h.paisDaOrg = "US";
    expect(await versaoGravada(formulario("BR"))).toEqual({ estado: VERSAO_DOS_TERMOS, auditoria: VERSAO_DOS_TERMOS });
  });

  it("sem país no formulário: vale o país da organização, lido no servidor", async () => {
    h.paisDaOrg = "US";
    expect(await versaoGravada(formulario())).toEqual({ estado: VERSAO_DOS_TERMOS_EM_INGLES, auditoria: VERSAO_DOS_TERMOS_EM_INGLES });
  });

  it("sem país no formulário e leitura que falha: recusa, sem gravar aceite", async () => {
    h.leituraFalha = true;
    expect(await acceptWelcome(formulario())).toMatchObject({ ok: false, error: "db_error" });
    expect(h.patches).toEqual([]);
  });
});
