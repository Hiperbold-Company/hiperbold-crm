/**
 * MENU POR ÁREAS DO V49 — o casco novo.
 *
 * O menu lista as áreas (Conversas, não Chat/Radar), a faixa de abas segue a
 * área da tela (Contatos tem Campanhas, não Etapas do funil) e a IA ganha a
 * coluna lateral Montar / Ensinar / Acompanhar.
 *
 * O que não é o objeto do teste (contadores, busca, cartão da empresa, ação de
 * recolher) é dublado; a navegação e o catálogo são os de verdade.
 */
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ pathname: "/app/inbox" }));

vi.mock("next/navigation", () => ({
  usePathname: () => h.pathname,
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn(), prefetch: vi.fn() }),
  useSearchParams: () => new URLSearchParams(""),
}));
vi.mock("@/hooks/auth/AuthProvider", () => ({
  useAuth: () => ({
    user: { is_platform_admin: false, support: null },
    activeOrg: {
      role: "admin",
      interface_settings: undefined,
      modulos_ligados: [],
      capacidades_ligadas: [],
    },
  }),
  useUser: () => ({ is_platform_admin: false, support: null }),
  usePermission: () => true,
}));
vi.mock("@/hooks/navigation/prefetchPorIntencao", () => ({ usePrefetchPorIntencao: () => () => ({}) }));
vi.mock("@/app/actions/shell/toggleSidebar", () => ({ toggleSidebar: vi.fn() }));
vi.mock("@/components/connections/ConnectionHealthDot", () => ({ ConnectionHealthDot: () => null }));
vi.mock("@/components/shell/ContadorDaFila", () => ({ ContadorDaFila: () => null }));
vi.mock("@/components/shell/ContadorDeCasos", () => ({ ContadorDeCasos: () => null }));
vi.mock("@/components/shell/ContadorDeTarefas", () => ({ ContadorDeTarefas: () => null }));
vi.mock("@/components/shell/VersionFooter", () => ({ VersionFooter: () => null }));
vi.mock("@/components/shell/AlertsBell", () => ({ AlertsBell: () => null }));
vi.mock("@/components/shell/AvisoDePropostaEmDestaque", () => ({ AvisoDePropostaEmDestaque: () => null }));
vi.mock("@/components/shell/BotaoAjuda", () => ({ BotaoAjuda: () => null }));
vi.mock("@/components/shell/SearchTrigger", () => ({ SearchTrigger: () => null }));
vi.mock("@/components/shell/SinoDeTarefas", () => ({ SinoDeTarefas: () => null }));
vi.mock("@/components/shell/redesign/MarcaECartaoDaEmpresa", () => ({
  CartaoDaEmpresa: () => null,
  MarcaDoMenu: () => null,
}));
vi.mock("@/components/shell/redesign/MenuDoUsuarioNovo", () => ({ MenuDoUsuarioNovo: () => null }));
vi.mock("@/components/shell/redesign/TodasAsSecoes", () => ({ TodasAsSecoes: () => null }));

import { BarraDaArea } from "@/components/shell/redesign/BarraDaArea";
import { ColunaDaIA } from "@/components/shell/redesign/ColunaDaIA";
import { MenuLateral } from "@/components/shell/redesign/MenuLateral";
import { IdiomaProvider } from "@/lib/i18n/IdiomaProvider";
import { ProvedorDoRedesign } from "@/lib/redesign/contexto";
import {
  lerOrigemNasConfiguracoes,
  limparOrigemSeSaiu,
  marcarOrigemNasConfiguracoes,
} from "@/lib/redesign/origem-das-configuracoes";

function Casco(): ReactNode {
  return (
    <ProvedorDoRedesign ligado>
      <MenuLateral collapsed={false} />
      <BarraDaArea />
      <ColunaDaIA />
    </ProvedorDoRedesign>
  );
}

function monta(pathname: string) {
  h.pathname = pathname;
  render(<Casco />);
  return {
    menu: screen.getByRole("navigation", { name: "Navegação principal" }),
    faixa: screen.getByRole("navigation", { name: "Seções da área" }),
  };
}

afterEach(() => {
  cleanup();
  limparOrigemSeSaiu(() => false);
});

describe("menu por áreas do v49", () => {
  it("o menu mostra Conversas e não Chat nem Radar como itens", () => {
    const { menu } = monta("/app/inbox");
    expect(within(menu).getByRole("link", { name: /Conversas/ })).toBeTruthy();
    expect(within(menu).queryByRole("link", { name: /^Chat/ })).toBeNull();
    expect(within(menu).queryByRole("link", { name: /Radar/ })).toBeNull();
    expect(within(menu).getByRole("link", { name: /Conversas/ }).getAttribute("aria-current")).toBe("page");
  });

  it("em /app/contacts a faixa tem Campanhas e não Etapas do funil", () => {
    const { faixa } = monta("/app/contacts");
    expect(within(faixa).getByRole("link", { name: "Campanhas" })).toBeTruthy();
    expect(within(faixa).queryByRole("link", { name: "Etapas do funil" })).toBeNull();
  });

  it("em /app/ai/memory a coluna da IA mostra Ensinar e Memória acesa; a faixa não aparece", () => {
    monta("/app/ai/memory");
    const coluna = screen.getByRole("navigation", { name: "Seções da IA" });
    expect(within(coluna).getByText("Ensinar")).toBeTruthy();
    expect(within(coluna).getByText("Montar")).toBeTruthy();
    expect(within(coluna).getByText("Acompanhar")).toBeTruthy();
    const memoria = within(coluna).getByRole("link", { name: "Memória" });
    expect(memoria.getAttribute("aria-current")).toBe("page");
    expect(within(screen.getByRole("navigation", { name: "Seções da área" })).queryAllByRole("link")).toEqual([]);
  });

  it("fora da IA não há coluna da IA", () => {
    monta("/app/contacts");
    expect(screen.queryByRole("navigation", { name: "Seções da IA" })).toBeNull();
  });

  it("em /app/team a coluna de Configurações mostra as seções do v2 (Sua empresa…Sua conta), Equipe acesa, a trilha e nenhuma aba na faixa", () => {
    const { faixa } = monta("/app/team");
    const coluna = screen.getByRole("navigation", { name: "Seções das Configurações" });
    for (const g of ["Sua empresa", "Conexões e IA", "Comercial", "Sua conta"]) expect(within(coluna).getByText(g)).toBeTruthy();
    expect(within(coluna).getByRole("link", { name: "Equipe" }).getAttribute("aria-current")).toBe("page");
    expect(within(coluna).getByRole("link", { name: "Configurações" }).getAttribute("href")).toBe("/app/settings");
    // Tipos de agendamento é aba da Agenda: não entra na coluna.
    expect(within(coluna).queryByRole("link", { name: "Tipos de agendamento" })).toBeNull();
    expect(within(faixa).queryAllByRole("link")).toEqual([]);
    expect(screen.getByText("Configurações", { selector: "p > span" }).parentElement?.textContent).toBe("Configurações›Sua empresa");
  });

  it("em /app/settings/tenant/agenda (aba da Agenda) não há coluna de Configurações e a faixa é a da Agenda", () => {
    const { faixa } = monta("/app/settings/tenant/agenda");
    expect(screen.queryByRole("navigation", { name: "Seções das Configurações" })).toBeNull();
    expect(within(faixa).getByRole("link", { name: "Tipos de agendamento" })).toBeTruthy();
  });
});


describe("Configurações no v2: a tela que mora em outra área mantém a coluna", () => {
  const trilha = () => screen.getByText("Configurações", { selector: "p > span" }).parentElement?.textContent;
  const coluna = () => screen.queryByRole("navigation", { name: "Seções das Configurações" });

  it("Conexões (área fora do menu): coluna, trilha e Configurações aceso no menu", () => {
    const { menu } = monta("/app/connections");
    expect(within(coluna()!).getByRole("link", { name: "Conexões" }).getAttribute("aria-current")).toBe("page");
    expect(trilha()).toBe("Configurações›Conexões e IA");
    // O rodapé do menu (link para /app/settings fora da coluna) acende; nenhuma área acende.
    const rodape = screen
      .getAllByRole("link")
      .filter((a) => a.getAttribute("href") === "/app/settings" && !coluna()!.contains(a));
    expect(rodape.map((a) => a.getAttribute("aria-current"))).toEqual(["page"]);
    expect(within(menu).queryAllByRole("link").filter((a) => a.getAttribute("aria-current") === "page" && a.getAttribute("href") !== "/app/settings")).toEqual([]);
  });

  it("Webhooks e regras também mantém a coluna", () => {
    monta("/app/webhooks");
    expect(within(coluna()!).getByRole("link", { name: "Webhooks e regras" }).getAttribute("aria-current")).toBe("page");
    expect(trilha()).toBe("Configurações›Conexões e IA");
  });

  it("Aviso de agendamento pela Agenda: abas da Agenda, sem a coluna de Configurações", () => {
    const { faixa, menu } = monta("/app/agenda/avisos");
    expect(coluna()).toBeNull();
    expect(within(faixa).getByRole("link", { name: "Aviso de agendamento" }).getAttribute("aria-current")).toBe("page");
    expect(within(menu).getByRole("link", { name: /Agenda/ }).getAttribute("aria-current")).toBe("page");
  });

  it("Aviso de agendamento vindo de Configurações: o clique na coluna grava a origem e a coluna fica", () => {
    monta("/app/team");
    fireEvent.click(within(coluna()!).getByRole("link", { name: "Aviso de agendamento" }));
    expect(lerOrigemNasConfiguracoes()).toBe("/app/agenda/avisos");
    cleanup();
    const { faixa } = monta("/app/agenda/avisos");
    expect(within(coluna()!).getByRole("link", { name: "Aviso de agendamento" }).getAttribute("aria-current")).toBe("page");
    expect(trilha()).toBe("Configurações›Comercial");
    expect(within(faixa).queryAllByRole("link")).toEqual([]);
  });

  it("saindo do destino, a origem se apaga: a Agenda volta a ter as abas dela", () => {
    marcarOrigemNasConfiguracoes("/app/agenda/avisos");
    monta("/app/agenda");
    expect(lerOrigemNasConfiguracoes()).toBeNull();
    expect(coluna()).toBeNull();
  });

  it("Tipos de agendamento não é de Configurações no v2: nem com origem gravada há coluna", () => {
    marcarOrigemNasConfiguracoes("/app/settings/tenant/agenda");
    monta("/app/settings/tenant/agenda");
    expect(coluna()).toBeNull();
  });
});

describe("rótulo curto no trilho recolhido", () => {
  function trilho(locale: string, collapsed: boolean) {
    h.pathname = "/app/contacts";
    render(
      <IdiomaProvider locale={locale}>
        <ProvedorDoRedesign ligado>
          <MenuLateral collapsed={collapsed} />
        </ProvedorDoRedesign>
      </IdiomaProvider>,
    );
    return screen.getByRole("navigation", { name: /Main navigation|Navegação principal/ });
  }

  it("em inglês, recolhido, Conversas vira Inbox (Conversations partia no meio da palavra)", () => {
    const menu = trilho("en", true);
    expect(within(menu).getByRole("link", { name: /Inbox/ })).toBeTruthy();
    expect(within(menu).queryByRole("link", { name: /Conversations/ })).toBeNull();
  });

  it("em inglês, aberto, segue Conversations", () => {
    const menu = trilho("en", false);
    expect(within(menu).getByRole("link", { name: /Conversations/ })).toBeTruthy();
  });

  it("em português, recolhido, segue Conversas", () => {
    const menu = trilho("pt-BR", true);
    expect(within(menu).getByRole("link", { name: /Conversas/ })).toBeTruthy();
    expect(within(menu).queryByRole("link", { name: /Caixa de entrada/ })).toBeNull();
  });
});
