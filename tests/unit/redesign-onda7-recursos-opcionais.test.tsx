/**
 * RECURSOS OPCIONAIS NA ONDA 7 — igual ao protótipo v49 (RecursosOpcionais.dc.html): título e frase
 * novos, aviso do plano, grade de cartões com ícone, interruptor e rodapé com "Ajustar". Desligado,
 * a lista de sempre (LinhaDoRecurso, sem marca do redesign).
 *
 * Falta dado: "Ver planos"/"Disponível no Max" (o catálogo não sabe que recurso exige que plano) e
 * o "Onde aparece no menu" por recurso. O interruptor é SÓ LEITURA: quem liga é a tela do assunto.
 * NÃO prova a aparência.
 */
import { cleanup, render, screen, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

const redesign = vi.hoisted(() => ({ ligado: false, plano: "Pro" as string | null }));

vi.mock("next/link", () => ({
  default: ({ href, children, ...r }: { href: string; children: ReactNode }) => (
    <a href={href} {...r}>
      {children}
    </a>
  ),
}));
vi.mock("next/navigation", () => ({ redirect: vi.fn() }));
vi.mock("@/lib/redesign/chave", () => ({ redesignNaRequisicao: async () => redesign.ligado }));
vi.mock("@/lib/auth/server", () => ({
  requireAuth: async () => ({ id: "u1", idioma: "pt-BR", is_platform_admin: false, support: null }),
  resolveActiveOrg: async () => ({ orgId: "o1", role: "admin" }),
}));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => ({}) }));
vi.mock("@/lib/logger", () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));
vi.mock("@/lib/recursos-opcionais/estado", () => ({
  fontesDaEmpresa: async () => ({ modulos: null, settings: {}, servidor: {}, telefonia: false }),
}));
vi.mock("@/lib/billing/planos/plano-da-organizacao", () => ({
  planoDaOrganizacao: async () => ({
    leituraFalhou: false,
    plano: redesign.plano ? { code: "pro", name: redesign.plano, version: 1 } : null,
    contrato: null,
    limites: {},
  }),
}));

import RecursosOpcionaisPage from "@/app/app/settings/recursos/page";

async function montar(ligado: boolean) {
  redesign.ligado = ligado;
  const ui = await RecursosOpcionaisPage();
  return render(ligado ? <div data-redesign="ligado">{ui}</div> : ui);
}

afterEach(cleanup);

describe("Recursos opcionais — onda 7", () => {
  it("desligado: a lista de sempre, sem cartões nem marca do redesign", async () => {
    const { container } = await montar(false);
    expect(
      screen.getByText(
        "Tudo o que se liga e desliga, num lugar só. Cada recurso continua sendo ligado na tela dele: o botão Ajustar leva até lá.",
      ),
    ).toBeTruthy();
    expect(container.querySelector("[data-rd-ajustes]")).toBeNull();
    expect(container.querySelector("[data-rd-faixa]")).toBeNull();
    expect(container.querySelector('[role="switch"]')).toBeNull();
    expect(screen.queryByText(/Seu plano atual/)).toBeNull();
    expect(container.querySelectorAll("li[data-recurso]").length).toBeGreaterThan(5);
  });

  it("ligado: frase do protótipo e aviso com o plano atual (sem inventar cadeado)", async () => {
    const { container } = await montar(true);
    expect(
      screen.getByText(
        "Ligue só o que a sua empresa usa. O que ficar desligado some do menu, e os dados continuam guardados.",
      ),
    ).toBeTruthy();
    expect(screen.getByText("Seu plano atual é o Pro.")).toBeTruthy();
    expect(container.textContent).not.toMatch(/Disponível no Max|Ver planos/);
  });

  it("ligado: cada recurso vira cartão da grade, com interruptor de leitura e o mesmo conjunto de recursos", async () => {
    const { container: antes } = await montar(false);
    const idsAntes = [...antes.querySelectorAll("li[data-recurso]")].map((l) => l.getAttribute("data-recurso"));
    cleanup();
    const { container } = await montar(true);
    const cartoes = [...container.querySelectorAll('li[data-rd-ajustes="cartao-cfg"]')] as HTMLElement[];
    // C14: a seção "Depende do plano" acrescenta 3 cartões de exibição (data-recurso "plano-*"), fora do catálogo.
    const ids = cartoes.map((c) => c.getAttribute("data-recurso"));
    expect(ids.filter((i) => !i?.startsWith("plano-"))).toEqual(idsAntes);
    expect(ids.filter((i) => i?.startsWith("plano-"))).toEqual(["plano-api", "plano-mcp", "plano-comentario_instagram"]);
    expect(container.querySelectorAll('ul[data-rd-ajustes="grade-cfg"]').length).toBe(4);
    const comInterruptor = cartoes.filter((c) => c.querySelector('[role="switch"]'));
    expect(comInterruptor.some((c) => c.getAttribute("data-recurso")?.startsWith("plano-"))).toBe(false);
    expect(comInterruptor.length).toBeGreaterThan(0);
    for (const c of comInterruptor) {
      const sw = within(c).getByRole("switch");
      expect(sw.getAttribute("aria-disabled")).toBe("true");
      expect(["true", "false"]).toContain(sw.getAttribute("aria-checked"));
    }
  });

  it("ligado: sem plano lido, o aviso não aparece", async () => {
    redesign.plano = null;
    try {
      await montar(true);
      expect(screen.queryByText(/Seu plano atual/)).toBeNull();
    } finally {
      redesign.plano = "Pro";
    }
  });
});
