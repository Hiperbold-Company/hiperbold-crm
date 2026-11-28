/**
 * Onda 7 E: o casco do painel da Plataforma (`/admin`) como o protótipo v49.
 *
 * Desligada, a casca é a de sempre (tarja amarela, menu corrido em inglês, topo
 * com busca). Ligada: selo "PLATAFORMA", seções, "Voltar para o CRM", cartão do
 * usuário, sem a tarja amarela, e o aviso de SMTP vira a faixa fina de
 * informação (com o mesmo link). Nada some: a busca (⌘K) e a troca de tema
 * seguem alcançáveis, e telas condicionadas a módulo seguem condicionadas.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, within } from "@testing-library/react";

import { AdminShell } from "@/components/admin/AdminShell";
import { ProvedorDoRedesign } from "@/lib/redesign/contexto";
import { ThemeProvider } from "@/lib/theme";

vi.mock("@/hooks/useAdminDashboardResumo", () => ({ useAdminDashboardResumo: () => ({ data: undefined }) }));
vi.mock("next/navigation", () => ({
  usePathname: () => "/admin/tenants",
}));

window.matchMedia = vi.fn().mockImplementation((query: string) => ({
  matches: false,
  media: query,
  addEventListener: vi.fn(),
  removeEventListener: vi.fn(),
})) as unknown as typeof window.matchMedia;

afterEach(cleanup);

function monta(ligado: boolean, extra: { semSmtp?: boolean; modulos?: ("cobranca")[] } = {}) {
  return render(
    <ThemeProvider>
      <ProvedorDoRedesign ligado={ligado}>
        <AdminShell
          userEmail="dono@exemplo.com"
          semSmtp={extra.semSmtp}
          modulosLigados={extra.modulos}
        >
          <p>conteudo</p>
        </AdminShell>
      </ProvedorDoRedesign>
    </ThemeProvider>,
  );
}

describe("casco da plataforma, chave desligada", () => {
  it("é a casca de antes: tarja amarela, menu corrido, sem marca do redesign", () => {
    const { container } = monta(false, { semSmtp: true });
    expect(container.querySelector("[data-rd-plataforma]")).toBeNull();
    expect(screen.getByRole("region", { name: "Modo Plataforma" })).toBeInTheDocument();
    expect(screen.getByText("Sair pra app pessoal")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /Tenants/ })).toBeInTheDocument();
    expect(screen.getByText("Voltar pra app")).toBeInTheDocument();
    expect(screen.queryByText("Voltar para o CRM")).toBeNull();
    // aviso de SMTP no formato de antes: preso ao topo, na cor de aviso
    expect(screen.getByRole("status", { name: "Aviso: sem SMTP na instalação" }).className).toContain(
      "sticky",
    );
  });
});

describe("casco da plataforma, chave ligada", () => {
  it("tem o selo PLATAFORMA e as seções do v49 com itens em pt-BR", () => {
    monta(true);
    expect(screen.getByText("Plataforma")).toHaveAttribute("data-rd-plataforma", "menu-selo");
    const menu = screen.getByRole("navigation", { name: "Navegação plataforma" });
    for (const secao of ["Visão geral", "Clientes", "Produto", "Canais", "Segurança", "Sistema"]) {
      expect(within(menu).getByText(secao)).toBeInTheDocument();
    }
    for (const item of [
      "Painel",
      "Incidentes",
      "Relatos",
      "Empresas",
      "Usuários",
      "Uso",
      "Cadastro",
      "Módulos",
      "Extensões",
      "Marca da instalação",
      "Meta",
      "Google",
      "E-mail",
      "Caixa de entrada",
      "Destinos internos",
      "Admins da plataforma",
      "Auditoria",
      "LGPD",
      "Credenciais",
      "Recursos opcionais",
    ]) {
      expect(within(menu).getByRole("link", { name: item })).toBeInTheDocument();
    }
    expect(within(menu).queryByText("Dashboard")).toBeNull();
    expect(within(menu).getByRole("link", { name: "Empresas" })).toHaveAttribute("aria-current", "page");
  });

  it("Cobrança segue condicionada ao módulo", () => {
    monta(true);
    expect(screen.queryByRole("link", { name: "Cobrança" })).toBeNull();
    cleanup();
    monta(true, { modulos: ["cobranca"] });
    expect(screen.getByRole("link", { name: "Cobrança" })).toHaveAttribute("href", "/admin/cobranca");
  });

  it("rodapé: Voltar para o CRM (mesmo destino do Sair pra app pessoal) e cartão do usuário", () => {
    monta(true);
    expect(screen.getByRole("link", { name: "Voltar para o CRM" })).toHaveAttribute("href", "/app");
    expect(screen.getByText("Admin da plataforma")).toBeInTheDocument();
    expect(screen.getByText("dono@exemplo.com")).toBeInTheDocument();
    expect(screen.getByText("DO")).toBeInTheDocument();
  });

  it("sem a tarja amarela; a busca e a troca de tema continuam alcançáveis", () => {
    monta(true);
    expect(screen.queryByRole("region", { name: "Modo Plataforma" })).toBeNull();
    expect(screen.queryByText("MODO PLATAFORMA")).toBeNull();
    expect(screen.queryByText("Sair pra app pessoal")).toBeNull();
    expect(screen.getAllByRole("button", { name: "Buscar telas da instalação" }).length).toBeGreaterThan(0);
    expect(screen.getAllByRole("button", { name: /^Tema:/ }).length).toBeGreaterThan(0);
  });

  it("o aviso de SMTP vira a faixa fina de informação, com o mesmo link", () => {
    monta(true, { semSmtp: true });
    const faixa = screen.getByRole("status", { name: "Aviso: sem SMTP na instalação" });
    expect(faixa).toHaveAttribute("data-rd-plataforma", "faixa-info");
    expect(faixa.className).not.toContain("sticky");
    expect(within(faixa).getByRole("link", { name: "Configurar em /admin/email" })).toHaveAttribute(
      "href",
      "/admin/email",
    );
  });

  it("sem SMTP faltando, não há faixa", () => {
    monta(true, { semSmtp: false });
    expect(screen.queryByRole("status", { name: "Aviso: sem SMTP na instalação" })).toBeNull();
  });
});
