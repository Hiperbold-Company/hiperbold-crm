/**
 * ONDA 7 — O CASCO DO V49.
 *
 * (a) Desligada: a moldura de sempre, sem marca nova; o menu sem cookie nasce
 *     aberto como sempre, e as ferramentas do topo saem com o DOM de antes.
 * (b) Ligada: o menu nasce como TRILHO de 76px (ícone + rótulo pequeno), com
 *     Início…Automações e "Mais"; a faixa de cima só tem as abas da área e some
 *     na tela sem abas; busca (⌘K) e avisos continuam alcançáveis, no trilho.
 *
 * Dublês só para o que fala com a rede (contadores, versão, sino de tarefas) e
 * para a paleta do ⌘K, que tem teste próprio.
 */
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { Role } from "@/lib/auth/types";

const estado = { role: "admin" as Role, caminho: "/app/kanban" };

const usuario = {
  id: "u-1",
  email: "rosana@exemplo.com",
  full_name: "Rosana Silva",
  avatar_url: null,
  is_platform_admin: false,
  support: null,
  organizations: [{ organization_id: "org-1", organization_name: "Clínica Bem Estar", logo_url: null }],
};

vi.mock("@/hooks/auth/AuthProvider", () => {
  const org = () => ({
    orgId: "org-1",
    name: "Clínica Bem Estar",
    role: estado.role,
    interface_settings: undefined,
    modulos_ligados: [],
    capacidades_ligadas: [],
  });
  return {
    useAuth: () => ({ user: usuario, activeOrg: org(), signOut: vi.fn() }),
    useUser: () => usuario,
    useActiveOrg: () => org(),
    usePermission: () => true,
  };
});
vi.mock("next/navigation", () => ({
  usePathname: () => estado.caminho,
  useRouter: () => ({ prefetch: vi.fn(), push: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock("@/app/actions/shell/toggleSidebar", () => ({ toggleSidebar: vi.fn() }));
vi.mock("@/app/actions/shell/setActiveOrg", () => ({ setActiveOrg: vi.fn() }));
vi.mock("@/app/actions/settings/trocarIdioma", () => ({ trocarIdioma: vi.fn() }));
vi.mock("@/components/shell/OrganizationTransitionProvider", () => ({
  useOrganizationTransition: () => ({ begin: vi.fn(), cancel: vi.fn() }),
}));
vi.mock("@/lib/theme", () => ({ useTheme: () => ({ theme: "light", setTheme: vi.fn() }) }));
vi.mock("@/hooks/atendimento/useSinalDePresenca", () => ({ useSinalDePresenca: vi.fn() }));
vi.mock("@/hooks/notifications/useInboundMessageAlerts", () => ({ useInboundMessageAlerts: vi.fn() }));
vi.mock("@/hooks/calls/useInboundCallAlerts", () => ({ useInboundCallAlerts: vi.fn() }));
vi.mock("@/hooks/notifications/useCrmAlerts", () => ({ useCrmAlerts: vi.fn() }));
vi.mock("@/lib/notifications/notify_open", () => ({ useNotifyOpenFromServiceWorker: vi.fn() }));
vi.mock("@/lib/notifications/service_worker", () => ({ ensureNotifyServiceWorker: vi.fn() }));
vi.mock("@/components/shell/BarraDeProgressoNavegacao", () => ({ BarraDeProgressoNavegacao: () => null }));
vi.mock("@/components/shell/ContadorDaFila", () => ({
  ContadorDaFila: ({ compacto }: { compacto: boolean }) => (
    <span data-testid="contador-fila" data-compacto={String(compacto)}>7</span>
  ),
}));
vi.mock("@/components/shell/ContadorDeCasos", () => ({ ContadorDeCasos: () => null }));
vi.mock("@/components/shell/ContadorDeTarefas", () => ({ ContadorDeTarefas: () => null }));
vi.mock("@/components/connections/ConnectionHealthDot", () => ({ ConnectionHealthDot: () => null }));
vi.mock("@/components/shell/VersionFooter", () => ({ VersionFooter: () => <p data-testid="versao">2.7.1</p> }));
vi.mock("@/components/shell/CommandPalette", () => ({
  CommandPalette: ({ open }: { open: boolean }) => (open ? <div role="dialog" aria-label="Paleta" /> : null),
}));
vi.mock("@/components/shell/SinoDeTarefas", () => ({
  SinoDeTarefas: ({ trilho }: { trilho?: unknown }) => (
    <span data-testid="sino-tarefas" data-trilho={trilho ? "sim" : "nao"} />
  ),
}));
vi.mock("@/hooks/ai/useAgentInbox", () => ({ useAgentInbox: () => ({ data: { open_count: 3, items: [] } }) }));
vi.mock("@/hooks/notifications/useSonsDaCentral", () => ({ useSonsDaCentral: vi.fn() }));
vi.mock("@/components/shell/AvisoDePropostaEmDestaque", () => ({
  AvisoDePropostaEmDestaque: () => <div data-testid="aviso-proposta" />,
}));
vi.mock("@/components/shell/Sidebar", () => ({ Sidebar: () => <div data-testid="moldura-antiga-sidebar" /> }));
vi.mock("@/components/shell/TopBar", () => ({ TopBar: () => <div data-testid="moldura-antiga-topbar" /> }));
vi.mock("@/components/shell/BarraInferior", async (original) => ({
  ...(await original<Record<string, unknown>>()),
  BarraInferior: () => <div data-testid="moldura-antiga-barra-inferior" />,
}));

import { SearchTrigger } from "@/components/shell/SearchTrigger";
import { menuRecolhido } from "@/lib/redesign/casco";
import { ProvedorDaOcupacaoDoRodape } from "@/lib/ui/rodape-ocupado";
import { AppShell } from "@/app/app/_components/AppShell";

afterEach(cleanup);

function montar(redesign: boolean, recolhido: boolean, caminho = "/app/kanban") {
  estado.caminho = caminho;
  return render(
    <ProvedorDaOcupacaoDoRodape>
      <AppShell sidebarCollapsed={recolhido} podeAtender ajudaBase="https://ajuda.exemplo.com" redesign={redesign}>
        <p>conteúdo</p>
      </AppShell>
    </ProvedorDaOcupacaoDoRodape>,
  );
}

describe("menu recolhido por padrão", () => {
  it("desligada: só o cookie '1' recolhe (sem cookie, aberto como sempre)", () => {
    expect(menuRecolhido(false, undefined)).toBe(false);
    expect(menuRecolhido(false, "1")).toBe(true);
    expect(menuRecolhido(false, "0")).toBe(false);
  });
  it("ligada: sem cookie nasce trilho; a escolha gravada continua valendo", () => {
    expect(menuRecolhido(true, undefined)).toBe(true);
    expect(menuRecolhido(true, "1")).toBe(true);
    expect(menuRecolhido(true, "0")).toBe(false);
  });
});

describe("casco — chave desligada", () => {
  it("a moldura de sempre, sem marca do casco no <main>", () => {
    const { container } = montar(false, false);
    expect(screen.getByTestId("moldura-antiga-sidebar")).toBeTruthy();
    expect(screen.getByTestId("moldura-antiga-topbar")).toBeTruthy();
    expect(container.querySelector("[data-rd-casco]")).toBeNull();
    expect(container.querySelector("main")?.hasAttribute("data-rd-casco")).toBe(false);
  });

  it("a busca do topo sai com o DOM de antes (botão 'Buscar...' com ⌘K)", () => {
    const { container } = render(<SearchTrigger />);
    expect(container.querySelector("[data-testid='busca-no-trilho']")).toBeNull();
    const botao = screen.getByRole("button", { name: /Buscar\.\.\./ });
    expect(botao.querySelector("kbd")?.textContent).toBe("⌘K");
  });
});

describe("casco — chave ligada", () => {
  it("o menu é o trilho de 76px com ícone e rótulo pequeno embaixo, na ordem do v49", () => {
    const { container } = montar(true, true);
    const menu = container.querySelector('aside[data-moldura="redesign"]') as HTMLElement;
    expect(menu.className).toContain("w-19");
    const nav = within(menu).getByRole("navigation", { name: "Navegação principal" });
    const rotulos = within(nav)
      .getAllByRole("link")
      .map((a) => a.textContent?.replace(/\d+/g, "").trim());
    expect(rotulos).toEqual([
      "Início",
      "Conversas",
      "Pipeline",
      "Contatos",
      "Tarefas",
      "Agenda",
      "Métricas",
      "IA",
      "Automações",
    ]);
    const pipeline = within(nav).getByRole("link", { name: /Pipeline/ });
    expect(pipeline.className).toContain("flex-col");
    expect(pipeline.getAttribute("aria-current")).toBe("page");
    expect(within(nav).getByRole("button", { name: "Todas as seções" }).textContent).toContain("Mais");
    // Rodapé do v49: Ajuda, Ajustes, conta e "»" para abrir; a versão só na lateral aberta.
    expect(within(menu).getByRole("link", { name: /Central de ajuda/ })).toBeTruthy();
    expect(within(menu).getByRole("link", { name: /Ajustes|Configurações/ })).toBeTruthy();
    expect(within(menu).getByTestId("menu-do-usuario")).toBeTruthy();
    expect(within(menu).getByRole("button", { name: "Abrir menu" })).toBeTruthy();
    expect(within(menu).queryByTestId("versao")).toBeNull();
  });

  it("nenhum item do trilho fica preso numa área rolável: Automações, Mais e Ajuda saem com rótulo, e quem rola é o trilho todo", () => {
    const { container } = montar(true, true);
    const trilho = container.querySelector("aside[data-moldura='redesign']") as HTMLElement;
    // Quem rola é o trilho inteiro (sem barra de rolagem comendo a largura do
    // rótulo); a lista do meio não tem rolagem própria que esconda item.
    expect(trilho.className).toContain("overflow-y-auto");
    const nav = trilho.querySelector("nav") as HTMLElement;
    expect(nav.className).not.toMatch(/overflow|flex-1/);
    for (const nome of [/^Conversas$/, /^Automações$/, /^Mais$/]) {
      // D-263: o rótulo quebra em duas linhas em vez de cortar com reticências ("Automaçõ...").
      const rotulo = within(nav).getByText(nome).className;
      expect(rotulo).not.toContain("truncate");
      expect(rotulo).toContain("[overflow-wrap:anywhere]");
    }
    expect(within(trilho).getByText("Ajuda")).toBeTruthy(); // com a central configurada (ajudaBase)
  });

  it("o contador sai como selo preso ao ícone (com número)", () => {
    const { container } = montar(true, true);
    const menu = container.querySelector('aside[data-moldura="redesign"]') as HTMLElement;
    const conversas = within(menu).getByRole("link", { name: /Conversas/ });
    const selo = conversas.querySelector('[data-rd-casco="selo"]') as HTMLElement;
    expect(within(selo).getByTestId("contador-fila").dataset.compacto).toBe("false");
  });

  it("busca (⌘K) e avisos ficam no trilho e funcionam", () => {
    const { container } = montar(true, true);
    const menu = container.querySelector('aside[data-moldura="redesign"]') as HTMLElement;
    const busca = within(menu).getByRole("button", { name: "Buscar (⌘K)" });
    fireEvent.click(busca);
    expect(screen.getByRole("dialog", { name: "Paleta" })).toBeTruthy();
    const avisos = within(menu).getByTestId("alerts-bell");
    expect(avisos.getAttribute("href")).toBe("/app/ai/inbox");
    expect(avisos.textContent).toContain("Avisos");
    expect(within(avisos).getByTestId("alerts-bell-count").textContent).toBe("3");
    expect(within(menu).getByTestId("sino-tarefas").dataset.trilho).toBe("sim");
  });

  it("a faixa de cima tem só as abas da área; sem abas, some no computador", () => {
    const { container } = montar(true, true, "/app/kanban");
    const faixa = container.querySelector('[data-rd-casco="faixa"]') as HTMLElement;
    expect(within(faixa).getByRole("navigation", { name: "Seções da área" })).toBeTruthy();
    expect(within(faixa).getByRole("link", { name: "Pipeline" })).toBeTruthy();
    expect(within(faixa).queryByRole("button", { name: /Buscar/ })).toBeNull();
    expect(within(faixa).queryByTestId("alerts-bell")).toBeNull();
    expect(faixa.className).toContain("md:h-11");
    expect(faixa.className).not.toContain("md:hidden");
    // O aviso de proposta é fixo e não mora dentro da faixa (esconder a faixa não o esconde).
    expect(faixa.contains(screen.getByTestId("aviso-proposta"))).toBe(false);
    cleanup();

    const inicio = montar(true, true, "/app/inicio");
    const faixaDoInicio = inicio.container.querySelector('[data-rd-casco="faixa"]') as HTMLElement;
    expect(faixaDoInicio.className).toContain("md:hidden");
  });

  it("o <main> leva a marca do casco (o CSS tira o respiro das telas de faixa de ponta a ponta)", () => {
    const { container } = montar(true, true);
    expect(container.querySelector("main")?.getAttribute("data-rd-casco")).toBe("principal");
  });

  it("o '»' abre para a lateral larga, com a versão de volta", () => {
    const { container } = montar(true, false);
    const menu = container.querySelector('aside[data-moldura="redesign"]') as HTMLElement;
    expect(menu.className).toContain("w-58");
    expect(within(menu).getByTestId("versao")).toBeTruthy();
    expect(within(menu).getByRole("button", { name: "Recolher menu" })).toBeTruthy();
  });
});
