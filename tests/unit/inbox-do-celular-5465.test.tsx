/**
 * O TOPO DO INBOX NO CELULAR PARA DE COMER METADE DA TELA (#5465, porte do oficial 1.132).
 *
 * No oficial: quatro abas de trabalho em UMA linha, o histórico num menu ao
 * lado, os filtros numa gaveta e "Iniciar conversa" virando o botão flutuante
 * "Nova conversa". Neste fork a gaveta de filtros já existia
 * (`components/shell/FiltrosNoCelular.tsx`, com teste próprio); o que entrou
 * aqui foi a linha de abas, o menu de situação, o contador em selo e o botão
 * flutuante.
 *
 * Diferenças do fork que o teste respeita: seis abas (sem "Pessoal") e sem
 * "Personalizar abas" — o fork não tem a faixa personalizável do #3313.
 *
 * O jsdom não tem motor de layout: o que se prende aqui é a ESTRUTURA que
 * produz a altura menor (classes, quem está na árvore, quem o menu oferece).
 */
import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";

import {
  InboxFilters,
  abasDoCelular,
  contarFiltrosAtivos,
  type InboxFiltersValue,
} from "@/components/inbox/InboxFilters";
import { BotaoIniciarConversa } from "@/components/inbox/PainelIniciarConversa";

vi.mock("@/hooks/auth/AuthProvider", () => ({
  useAuth: () => ({
    activeOrg: { orgId: "org-1", name: "Org", role: "manager", visibility_mode: "all" },
    user: { id: "user-1" },
  }),
  usePermission: () => true,
}));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn(), prefetch: vi.fn() }),
  usePathname: () => "/app/inbox",
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock("@/hooks/channels/useChannelSessions", () => ({
  channelLabel: (c: { display_name: string }) => c.display_name,
  useChannelSessions: () => ({
    data: [
      { id: "canal-1", display_name: "Ana · Corretora" },
      { id: "canal-2", display_name: "Marcos" },
    ],
  }),
}));
vi.mock("@/hooks/inbox/useConversationTags", () => ({
  useConversationTagVocabulary: () => ({ data: [] }),
}));
vi.mock("@/hooks/contacts/useContactTagVocabulary", () => ({
  useContactTagVocabulary: () => ({ data: [] }),
}));
vi.mock("@/hooks/inbox/useConversationCounts", () => ({
  useConversationCounts: () => ({
    data: { fila: 47, automatico: 12, mine: 8, all: 130, closed: 25, archived: 9 },
  }),
}));

const VALUE: InboxFiltersValue = { tab: "ai", search: "", onlyUnread: false };

let celular = false;
beforeEach(() => {
  celular = false;
  window.matchMedia = vi.fn().mockImplementation((q: string) => ({
    matches: celular && q.includes("max-width"),
    media: q,
    addEventListener: () => {},
    removeEventListener: () => {},
  })) as unknown as typeof window.matchMedia;
});
afterEach(cleanup);

function comQuery(ui: ReactNode) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={client}>{ui}</QueryClientProvider>);
}

function faixa(): HTMLElement {
  return screen.getByRole("tablist");
}

describe("faixa de abas — uma linha no celular (#5465)", () => {
  it("abaixo do `md` a faixa é UMA linha de largura natural, sem rolagem", () => {
    comQuery(<InboxFilters value={VALUE} onChange={() => {}} />);
    const classes = faixa().className.split(/\s+/);
    expect(classes, "a faixa voltou a quebrar no celular").toContain("max-md:flex-nowrap");
    expect(classes, "colunas iguais de volta: «Automático» corta a 320 px").not.toContain(
      "max-md:grid-cols-4",
    );
    for (const aba of screen.getAllByRole("tab")) {
      expect(aba.className.split(/\s+/)).not.toContain("max-md:w-full");
    }
    expect(classes).not.toContain("max-md:overflow-x-auto");
    // O computador não mudou: a coluna da lista ainda quebra em vez de esconder (#2745).
    expect(classes).toContain("flex-wrap");
    expect(classes).toContain("gap-x-1");
  });

  it("quatro abas na linha, duas no menu de situação — e as seis continuam na árvore", () => {
    comQuery(<InboxFilters value={VALUE} onChange={() => {}} />);
    const abas = screen.getAllByRole("tab");
    // A saída fácil para "não cabe" seria APAGAR aba.
    expect(abas).toHaveLength(6);

    const naLinha = abas.filter((a) => !a.className.includes("max-md:hidden"));
    const naGaveta = abas.filter((a) => a.className.includes("max-md:hidden"));

    expect(naLinha.map((a) => a.textContent?.replace(/\s+/g, ""))).toEqual([
      "Automático12",
      "Fila47",
      "Minhas8",
      "Todas130",
    ]);
    expect(naGaveta.map((a) => a.textContent?.match(/^[^\d]+/)?.[0])).toEqual([
      "Fechadas",
      "Arquivadas",
    ]);
  });

  it("com uma aba de histórico aberta, o menu diz onde a pessoa está", () => {
    comQuery(<InboxFilters value={{ ...VALUE, tab: "archived" }} onChange={() => {}} />);
    const botao = screen.getByTestId("menu-de-situacao");
    expect(botao.textContent).toContain("Arquivadas");
    expect(botao).toHaveAccessibleName("Arquivadas · Situação e abas");
  });

  it("o contador é um selo, não número solto ao lado do rótulo", () => {
    comQuery(<InboxFilters value={VALUE} onChange={() => {}} />);
    const aba = screen.getByRole("tab", { name: /Automático/ });
    const contador = within(aba).getByTestId("contador-da-aba");
    const classes = contador.className.split(/\s+/);
    expect(classes, "o contador voltou a ser texto solto no celular").toContain("max-md:rounded-full");
    // Pela escala do tema, nunca `text-[10px]` (cerca `tamanho-de-letra-pela-escala`).
    expect(classes).toContain("max-md:text-2xs");
    // No computador o número de sempre: o selo não vaza para fora do celular.
    expect(classes).not.toContain("rounded-full");
    expect(classes).toContain("text-[11px]");
    expect(contador.textContent).toBe("12");
  });

  it("clicar numa aba de histórico continua trocando o filtro", () => {
    const onChange = vi.fn();
    comQuery(<InboxFilters value={VALUE} onChange={onChange} />);
    fireEvent.mouseDown(screen.getByRole("tab", { name: /Arquivadas/ }));
    expect(onChange).toHaveBeenCalledWith({ ...VALUE, tab: "archived" });
  });
});

describe("um menu só na linha do celular (#5465)", () => {
  function gatilhosDaLinhaNoCelular(): HTMLElement[] {
    const linha = faixa().parentElement!;
    return Array.from(linha.querySelectorAll<HTMLElement>("button")).filter((b) => {
      if (b.getAttribute("role") === "tab") return false;
      return !b.className.split(/\s+/).includes("max-md:hidden");
    });
  }

  it("um gatilho na linha: as setas de rolagem saem do celular", () => {
    comQuery(<InboxFilters value={VALUE} onChange={() => {}} />);
    expect(gatilhosDaLinhaNoCelular().map((b) => b.getAttribute("data-testid"))).toEqual([
      "menu-de-situacao",
    ]);
    const unico = screen.getByTestId("menu-de-situacao");
    expect(unico).toHaveAccessibleName("Situação e abas");
    // Só no celular: no computador Fechadas e Arquivadas são abas da faixa.
    expect(unico.className.split(/\s+/)).toContain("md:hidden");
  });

  it("o menu leva ao histórico, com contador", async () => {
    const user = userEvent.setup({ delay: null });
    const onChange = vi.fn();
    comQuery(<InboxFilters value={VALUE} onChange={onChange} />);

    await user.click(screen.getByTestId("menu-de-situacao"));
    const itens = screen.getAllByRole("menuitemradio");
    expect(itens.map((el) => el.textContent?.match(/^[^\d]+/)?.[0])).toEqual([
      "Fechadas",
      "Arquivadas",
    ]);
    expect(itens.map((el) => el.textContent?.match(/\d+$/)?.[0])).toEqual(["25", "9"]);

    await user.click(screen.getByRole("menuitemradio", { name: /Arquivadas/ }));
    expect(onChange).toHaveBeenCalledWith(expect.objectContaining({ tab: "archived" }));
  });
});

describe("gaveta de filtros no celular (#5465)", () => {
  it("o botão «Filtros» mostra quantos filtros estão ligados, e a busca fica fora da gaveta", async () => {
    celular = true;
    const user = userEvent.setup({ delay: null });
    comQuery(
      <InboxFilters
        value={{ ...VALUE, onlyUnread: true, onlyGroups: true, channel_session_id: "canal-1" }}
        onChange={() => {}}
      />,
    );
    const gatilho = screen.getByRole("button", { name: /Filtros/ });
    expect(gatilho.textContent).toContain("3");
    expect(gatilho.getAttribute("aria-haspopup")).toBe("dialog");

    const busca = screen.getByLabelText("Buscar conversas");
    await user.click(gatilho);
    const gaveta = screen.getByRole("dialog", { name: "Filtros" });
    expect(gaveta.contains(busca)).toBe(false);
    expect(within(gaveta).getByLabelText("Filtrar por número de WhatsApp")).toBeInTheDocument();

    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog", { name: "Filtros" })).toBeNull();
  });
});

describe("o botão de iniciar conversa vira flutuante (#5465)", () => {
  it("a faixa larga some no celular e o comando fica no botão 'Nova conversa'", () => {
    comQuery(<BotaoIniciarConversa />);
    const faixaDoTopo = screen.getByRole("button", { name: "Iniciar conversa" });
    expect(faixaDoTopo.closest("div")?.className, "a faixa do topo não recolheu").toContain(
      "max-md:hidden",
    );

    const fab = screen.getByTestId("nova-conversa-no-celular");
    expect(fab.className.split(/\s+/)).toContain("fixed");
    expect(fab.className.split(/\s+/)).toContain("md:hidden");
    expect(fab.textContent).toContain("Nova conversa");
  });

  it("o fim da lista reserva o espaço do botão: a mesma conta do `bottom` dele mais a altura", () => {
    // O jsdom não mede layout: prende-se a conta. O botão fica a
    // safe-area + --rodape-ocupado + 1rem do fundo e tem h-11 no celular; a
    // reserva da lista tem de ser a soma das duas, senão cobre o último cartão.
    comQuery(<BotaoIniciarConversa />);
    const fab = screen.getByTestId("nova-conversa-no-celular");
    expect(fab.className.split(/\s+/)).toContain("h-11");
    // #5583: a reserva mora no FIM da rolagem (ConversationList), não na
    // coluna. A grade já desconta o --rodape-ocupado; a reserva de 4rem cobre
    // o 1rem do `bottom` mais os 2.75rem (h-11) do botão, com folga.
    const fonte = fs.readFileSync(path.join(process.cwd(), "components/inbox/ConversationList.tsx"), "utf8");
    expect(fonte).toContain("max-md:pb-[calc(4rem_+_env(safe-area-inset-bottom,0px))]");
    expect(4).toBeGreaterThanOrEqual(1 + 2.75);
    const daColuna = fs.readFileSync(path.join(process.cwd(), "components/inbox/InboxLayout.tsx"), "utf8");
    expect(daColuna).not.toMatch(/max-md:pb-\[calc\(env\(safe-area-inset-bottom\)/);
    const doBotao = fs.readFileSync(path.join(process.cwd(), "components/inbox/PainelIniciarConversa.tsx"), "utf8");
    expect(doBotao).toContain('bottom: "calc(env(safe-area-inset-bottom) + var(--rodape-ocupado, 0px) + 1rem)"');
  });

  it("no cabeçalho do redesign o botão continua um só, sem o flutuante", () => {
    comQuery(<BotaoIniciarConversa noCabecalho />);
    expect(screen.queryByTestId("nova-conversa-no-celular")).toBeNull();
  });
});

describe("as réguas puras da #5465", () => {
  it("abasDoCelular separa trabalho de histórico SEM reordenar", () => {
    expect(abasDoCelular(["ai", "unassigned", "mine", "all", "closed", "archived"])).toEqual({
      linha: ["ai", "unassigned", "mine", "all"],
      gaveta: ["closed", "archived"],
    });
    // Agente sem "Todas" (visibility_mode ≠ all): a linha fica com três.
    expect(abasDoCelular(["ai", "unassigned", "mine", "closed", "archived"])).toEqual({
      linha: ["ai", "unassigned", "mine"],
      gaveta: ["closed", "archived"],
    });
    // A linha nunca nasce vazia.
    expect(abasDoCelular(["closed", "archived"]).linha).toEqual(["closed", "archived"]);
  });

  it("contarFiltrosAtivos conta o que a gaveta esconde — e não a busca nem a aba", () => {
    expect(contarFiltrosAtivos({ tab: "ai", search: "ana", onlyUnread: false })).toBe(0);
    expect(contarFiltrosAtivos({ ...VALUE, onlyUnread: true })).toBe(1);
    expect(contarFiltrosAtivos({ ...VALUE, onlyGroups: true, channel_session_id: "c1" })).toBe(2);
    expect(
      contarFiltrosAtivos({
        ...VALUE,
        tag: ["vip", "obra"],
        tagMode: "e",
        assigned_to: "user-2",
        onlyAwaitingReply: true,
      }),
    ).toBe(3);
  });
});
