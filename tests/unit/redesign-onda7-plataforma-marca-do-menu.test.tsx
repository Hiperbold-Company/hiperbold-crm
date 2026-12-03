/**
 * Onda 7 E: a marca no topo do menu da Plataforma (ligado). Logo do produto
 * (logotipo) quando ninguém configurou marca própria; a logo configurada quando
 * existe; só o nome quando há nome próprio sem logo. Nunca o nome fixo do produto.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";

import { AdminSidebar } from "@/components/admin/AdminSidebar";
import { MarcaDaInstalacaoProvider } from "@/lib/branding/contexto";
import { ProvedorDoRedesign } from "@/lib/redesign/contexto";
import { ThemeProvider } from "@/lib/theme";

vi.mock("@/hooks/useAdminDashboardResumo", () => ({ useAdminDashboardResumo: () => ({ data: undefined }) }));
vi.mock("next/navigation", () => ({ usePathname: () => "/admin/tenants" }));
window.matchMedia = vi.fn().mockImplementation((query: string) => ({
  matches: false,
  media: query,
  addEventListener: vi.fn(),
  removeEventListener: vi.fn(),
})) as unknown as typeof window.matchMedia;

afterEach(cleanup);

function monta(marca: { name: string; logoUrl: string | null; logoDarkUrl?: string | null; initial: string }, ligado = true) {
  return render(
    <ThemeProvider>
      <MarcaDaInstalacaoProvider marca={marca}>
        <ProvedorDoRedesign ligado={ligado}>
          <AdminSidebar userEmail="dono@exemplo.com" />
        </ProvedorDoRedesign>
      </MarcaDaInstalacaoProvider>
    </ThemeProvider>,
  );
}

describe("marca no topo do menu da plataforma", () => {
  it("marca do produto: o logotipo (imagem acessível), sem o texto solto", () => {
    const { container } = monta({ name: "HiperCRM", logoUrl: null, initial: "H" });
    const marca = container.querySelector('[data-rd-plataforma="menu-marca"]') as HTMLElement;
    expect(marca.querySelector('[role="img"]')?.getAttribute("aria-label")).toBe("HiperCRM");
    expect(marca.querySelector("span.font-semibold")).toBeNull();
  });

  it("logo própria: a imagem configurada, com a versão escura quando existe", () => {
    const { container } = monta({ name: "Casa X", logoUrl: "https://cdn.x/logo.png", logoDarkUrl: "https://cdn.x/escura.png", initial: "C" });
    const imgs = container.querySelectorAll('[data-rd-plataforma="menu-marca"] img');
    expect(imgs).toHaveLength(2);
    expect(imgs[0]?.getAttribute("src")).toBe("https://cdn.x/logo.png");
    expect(imgs[1]?.getAttribute("src")).toBe("https://cdn.x/escura.png");
    expect(container.querySelector('[data-rd-plataforma="menu-marca"] [role="img"]')).toBeNull();
  });

  it("nome próprio sem logo: mantém o texto", () => {
    const { container } = monta({ name: "Casa X", logoUrl: null, initial: "C" });
    expect(container.querySelector('[data-rd-plataforma="menu-marca"]')?.textContent).toBe("Casa X");
    expect(container.querySelector('[data-rd-plataforma="menu-marca"] [role="img"]')).toBeNull();
  });

  it("desligado: sem marca do redesign e o menu de antes", () => {
    const { container } = monta({ name: "HiperCRM", logoUrl: null, initial: "H" }, false);
    expect(container.querySelector("[data-rd-plataforma]")).toBeNull();
  });
});
