/**
 * Menu lateral RECOLHIDO: mostra o ícone que o operador subiu em `/admin/marca`
 * (o mesmo da aba e do app instalado), e não a inicial do nome.
 *
 * Medido em produção: com logo e ícone enviados, a barra recolhida mostrava "H".
 * Sem ícone enviado, o comportamento de antes fica (inicial ou símbolo do
 * produto). Com marca própria da organização em vigor, o ícone da instalação
 * não entra — recolher o menu não pode trocar a marca.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render } from "@testing-library/react";

import { Sidebar } from "@/components/shell/Sidebar";
import { MarcaDoMenu } from "@/components/shell/redesign/MarcaECartaoDaEmpresa";
import { MarcaDaInstalacaoProvider } from "@/lib/branding/contexto";
import { ICONE_DESENHADO, iconeEnviado } from "@/lib/branding/icone";
import type { Branding } from "@/lib/branding";
import type { ActiveOrg, AuthUser } from "@/lib/auth/types";

const authRef: { user: Pick<AuthUser, "is_platform_admin">; activeOrg: ActiveOrg | null } = {
  user: { is_platform_admin: false },
  activeOrg: { orgId: "org-1", name: "Home Duo", role: "admin" },
};

vi.mock("@/hooks/auth/AuthProvider", () => ({
  useAuth: () => authRef,
  usePermission: () => false,
}));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ prefetch: vi.fn(), push: vi.fn(), refresh: vi.fn() }),
  usePathname: () => "/app/inbox",
}));
vi.mock("@/components/connections/ConnectionHealthDot", () => ({ ConnectionHealthDot: () => null }));
vi.mock("@/components/shell/ContadorDeCasos", () => ({ ContadorDeCasos: () => null }));
vi.mock("@/components/shell/ContadorDaFila", () => ({ ContadorDaFila: () => null }));
vi.mock("@/components/shell/ContadorDeTarefas", () => ({ ContadorDeTarefas: () => null }));
vi.mock("@/app/actions/shell/toggleSidebar", () => ({ toggleSidebar: vi.fn() }));
vi.mock("@/components/shell/VersionFooter", () => ({ VersionFooter: () => null }));

const ICONE = "https://storage.exemplo/storage/v1/object/public/brand-logos/platform/icone.png";
const COM_ICONE: Branding = {
  name: "Hiperbold CRM",
  logoUrl: "https://storage.exemplo/logo.png",
  initial: "H",
  iconUrl: ICONE,
};
const SEM_ICONE: Branding = { ...COM_ICONE, iconUrl: null };

function linhaDaMarca(): Element {
  return document.querySelector(".h-14")!;
}

afterEach(() => {
  cleanup();
  authRef.activeOrg = { orgId: "org-1", name: "Home Duo", role: "admin" };
});

describe("iconeEnviado", () => {
  it("devolve a URL do arquivo subido e null sem arquivo (nunca o ícone desenhado)", () => {
    expect(iconeEnviado("platform/abc.png", "https://s.exemplo")).toContain("platform/abc.png");
    expect(iconeEnviado(null, "https://s.exemplo")).toBeNull();
    expect(iconeEnviado("   ", "https://s.exemplo")).toBeNull();
    expect(iconeEnviado("platform/abc.png", "")).toBeNull();
    expect(iconeEnviado(null, "https://s.exemplo")).not.toBe(ICONE_DESENHADO);
  });
});

describe("Sidebar clássica recolhida", () => {
  it("com ícone enviado: mostra o ícone, sem a inicial", () => {
    render(
      <MarcaDaInstalacaoProvider marca={COM_ICONE}>
        <Sidebar collapsed />
      </MarcaDaInstalacaoProvider>,
    );
    const img = linhaDaMarca().querySelector("img");
    expect(img?.getAttribute("src")).toBe(ICONE);
    expect(img?.getAttribute("alt")).toBe("Hiperbold CRM");
    expect(linhaDaMarca().querySelector(".text-primary")).toBeNull();
  });

  it("controle — sem ícone enviado: a inicial, como antes", () => {
    render(
      <MarcaDaInstalacaoProvider marca={SEM_ICONE}>
        <Sidebar collapsed />
      </MarcaDaInstalacaoProvider>,
    );
    expect(linhaDaMarca().querySelector("img")).toBeNull();
    expect(linhaDaMarca().querySelector(".text-primary")?.textContent).toBe("H");
  });

  it("aberta: continua o logo completo, não o ícone", () => {
    render(
      <MarcaDaInstalacaoProvider marca={COM_ICONE}>
        <Sidebar collapsed={false} />
      </MarcaDaInstalacaoProvider>,
    );
    const srcs = [...linhaDaMarca().querySelectorAll("img")].map((i) => i.getAttribute("src"));
    expect(srcs).toContain("https://storage.exemplo/logo.png");
    expect(srcs).not.toContain(ICONE);
  });

  it("com marca própria da organização: mantém a inicial da organização", () => {
    authRef.activeOrg = { orgId: "org-1", name: "Home Duo", role: "admin", marca: { nome: "Casa Duo" } };
    render(
      <MarcaDaInstalacaoProvider marca={COM_ICONE}>
        <Sidebar collapsed />
      </MarcaDaInstalacaoProvider>,
    );
    expect(linhaDaMarca().querySelector("img")).toBeNull();
    expect(linhaDaMarca().querySelector(".text-primary")?.textContent).toBe("C");
  });
});

describe("Redesign: marca do menu recolhido", () => {
  it("com ícone enviado: mostra o ícone", () => {
    const { container } = render(
      <MarcaDaInstalacaoProvider marca={COM_ICONE}>
        <MarcaDoMenu aberto={false} />
      </MarcaDaInstalacaoProvider>,
    );
    expect(container.querySelector("img")?.getAttribute("src")).toBe(ICONE);
    expect(container.textContent).toBe("");
  });

  it("controle — sem ícone enviado: a inicial, como antes", () => {
    const { container } = render(
      <MarcaDaInstalacaoProvider marca={SEM_ICONE}>
        <MarcaDoMenu aberto={false} />
      </MarcaDaInstalacaoProvider>,
    );
    expect(container.querySelector("img")).toBeNull();
    expect(container.textContent).toBe("H");
  });
});
