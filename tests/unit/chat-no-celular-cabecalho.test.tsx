/**
 * O CABEÇALHO DA CONVERSA NO CELULAR: uma linha (voltar, nome, ação principal e
 * "⋮") e a folha com todas as outras ações. O que se prova é que nenhuma ação
 * de computador fica sem porta no celular, nos mesmos papéis e estados, e que a
 * confirmação aberta pela folha sobrevive ao fechamento dela.
 */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ComponentProps } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ role: "manager", support: null as null | { access_mode: string }, patch: vi.fn(), post: vi.fn() }));

vi.mock("@/hooks/auth/AuthProvider", () => ({
  usePermission: () => h.role !== "viewer",
  useFusoDaOrganizacao: () => "America/Sao_Paulo",
  useAuth: () => ({
    user: { id: "u-1", support: h.support, is_platform_admin: false },
    activeOrg: { orgId: "org-1", role: h.role },
  }),
}));
vi.mock("@/lib/api/client", () => ({
  apiClient: { get: vi.fn(async () => ({ data: [] })), post: h.post, patch: h.patch, delete: vi.fn() },
}));
vi.mock("@/hooks/voice/useVoiceSessionStatus", () => ({
  useVoiceSessionStatus: () => ({ data: { configured: true, paired: true } }),
}));
vi.mock("@/components/voice/VoiceCallContext", () => ({
  useVoiceCall: () => ({ call: null, startCall: vi.fn() }),
}));

import { ConversationHeader } from "@/components/inbox/ConversationHeader";
import { ProvedorDoRedesign } from "@/lib/redesign/contexto";

type Conv = ComponentProps<typeof ConversationHeader>["conversation"];
const BASE = {
  id: "cv-1",
  organization_id: "org-1",
  contact_id: "ct-1",
  status: "open",
  assigned_to_user_id: null,
  assignee_kind: "ai",
  snooze_until: null,
  is_group: false,
  tags: [],
  contacts: { id: "ct-1", display_name: "Fulana", name: null, phone_number: "5511999990000", is_personal: false },
};
const ESTADOS: Record<string, Conv> = {
  "aberta sem dono": BASE as unknown as Conv,
  minha: { ...BASE, status: "claimed", assigned_to_user_id: "u-1", assignee_kind: "user" } as unknown as Conv,
  "minha com a equipe": {
    ...BASE,
    status: "claimed",
    assigned_to_user_id: "u-1",
    assignee_kind: "user",
    bot_silenced_until: "2999-01-01T00:00:00Z",
  } as unknown as Conv,
  "de um colega": { ...BASE, status: "claimed", assigned_to_user_id: "u-2", assignee_kind: "user" } as unknown as Conv,
  encerrada: { ...BASE, status: "closed", assigned_to_user_id: "u-1", assignee_kind: "user" } as unknown as Conv,
  "arquivada de grupo": { ...BASE, status: "archived", is_group: true } as unknown as Conv,
  "contato pessoal": { ...BASE, contacts: { ...BASE.contacts, is_personal: true } } as unknown as Conv,
};

function largura(celular: boolean) {
  vi.stubGlobal("matchMedia", (q: string) => ({
    matches: celular && q === "(max-width: 767px)",
    media: q,
    addEventListener: () => {},
    removeEventListener: () => {},
  }));
}

/** Uma tela que muda de largura com o cabeçalho montado. */
interface Tela {
  estreita: boolean;
  toque?: boolean;
  avisos: Set<() => void>;
}

function montar(
  conv: Conv,
  { celular = true, redesign = false, matchMedia }: { celular?: boolean; redesign?: boolean; matchMedia?: Tela } = {},
) {
  if (matchMedia) {
    vi.stubGlobal("matchMedia", (q: string) => ({
      get matches() {
        return q === "(max-width: 767px)" ? matchMedia.estreita : q === "(pointer: coarse)" && matchMedia.toque === true;
      },
      media: q,
      addEventListener: (_: string, aviso: () => void) => matchMedia.avisos.add(aviso),
      removeEventListener: (_: string, aviso: () => void) => matchMedia.avisos.delete(aviso),
    }));
  } else largura(celular);
  const props = { onBuscar: vi.fn(), onVoltar: vi.fn(), onAbrirFicha: vi.fn(), onMarcarComoNaoLida: vi.fn() };
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const r = render(
    <QueryClientProvider client={qc}>
      <ProvedorDoRedesign ligado={redesign}>
        <ConversationHeader conversation={conv} {...props} />
      </ProvedorDoRedesign>
    </QueryClientProvider>,
  );
  return { ...props, container: r.container };
}

const nomes = (el: Element) =>
  [...el.querySelectorAll("button, a")].map((b) => (b.getAttribute("aria-label") ?? b.textContent ?? "").trim());
const SO_DO_CELULAR = ["Conversas", "Fulana · Ficha do contato", "Mais ações", "Ficha do contato"];

beforeEach(() => {
  h.role = "manager";
  h.support = null;
  h.patch.mockReset().mockResolvedValue({ data: {} });
  h.post.mockReset().mockResolvedValue({ data: {} });
  window.__PUBLIC_ENV__ = { ...window.__PUBLIC_ENV__, JITSI_SERVER_URL: "https://meet.exemplo.com" } as typeof window.__PUBLIC_ENV__;
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("nenhuma ação do computador fica sem porta no celular", () => {
  const casos = Object.keys(ESTADOS).flatMap((e) =>
    ["manager", "agent", "viewer"].flatMap((r) => [
      [e, r, "visual atual", false] as const,
      [e, r, "redesign", true] as const,
    ]),
  );
  it.each(casos)("%s (%s, %s)", async (estado, role, _nome, redesign) => {
    h.role = role;
    const { container } = montar(ESTADOS[estado]!, { celular: false, redesign });
    const noComputador = nomes(container).sort();
    expect(noComputador.length).toBeGreaterThan(1);
    cleanup();

    const { container: celular } = montar(ESTADOS[estado]!, { redesign });
    const naLinha = nomes(celular);
    await userEvent.click(screen.getByRole("button", { name: "Mais ações" }));
    const folha = screen.getByTestId("folha-de-acoes");
    const naFolha = nomes(folha);
    // O X da folha é o primeiro botão dela, e não é uma ação da conversa.
    expect(naFolha.shift()).toBe("Fechar");
    const semOrigem = (n: string) => n.replace(/^Devolver(?=Devolver ao automático$)/, "");
    const todas = [...naLinha, ...naFolha].map(semOrigem).map((n) => (n === "Abrir página do contato" ? "Ver contato" : n)).filter((n) => !SO_DO_CELULAR.includes(n));
    expect(todas.sort()).toEqual(noComputador);
  });
});

describe("a linha do cabeçalho no celular", () => {
  it.each([
    ["aberta sem dono", "Assumir"],
    ["de um colega", "Assumir"],
    ["minha com a equipe", "Devolver ao automático"],
    ["encerrada", "Reabrir"],
  ])("%s: a ação à vista é %s", (estado, nome) => {
    montar(ESTADOS[estado]!);
    expect(screen.getByRole("button", { name: nome })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Transferir" })).toBeNull();
  });

  it("voltar chama a volta, e tocar no nome abre a ficha", async () => {
    const { onVoltar, onAbrirFicha } = montar(ESTADOS["aberta sem dono"]!);
    await userEvent.click(screen.getByRole("button", { name: "Conversas" }));
    expect(onVoltar).toHaveBeenCalledTimes(1);
    const nome = within(screen.getByRole("heading")).getByRole("button", { name: /Fulana/ });
    nome.focus();
    await userEvent.keyboard("{Enter}");
    expect(onAbrirFicha).toHaveBeenCalledTimes(1);
  });

  it("suporte só leitura: dá para voltar e ver a ficha, sem nenhuma ação", () => {
    h.support = { access_mode: "support_readonly" };
    const { container } = montar(ESTADOS["aberta sem dono"]!);
    expect(nomes(container)).toEqual(["Conversas", "Fulana · Ficha do contato"]);
    expect(container).toHaveTextContent("Somente leitura");
  });

  it("no computador não há voltar, folha nem nome clicável", () => {
    const { container } = montar(ESTADOS["aberta sem dono"]!, { celular: false });
    for (const n of SO_DO_CELULAR) expect(nomes(container)).not.toContain(n);
  });
});

describe("girar o aparelho", () => {
  it("o diálogo aberto pela folha fica, e o cabeçalho só troca quando ele fecha", async () => {
    const tela = { estreita: true, avisos: new Set<() => void>() };
    const girar = (estreita: boolean) => act(() => { tela.estreita = estreita; tela.avisos.forEach((a) => a()); });
    montar(ESTADOS.minha!, { matchMedia: tela });
    await userEvent.click(screen.getByRole("button", { name: "Mais ações" }));
    await userEvent.click(within(screen.getByTestId("folha-de-acoes")).getByRole("button", { name: "Convidar" }));
    await screen.findByRole("dialog", { name: "Convidar colega" });

    girar(false);
    expect(screen.getByRole("dialog", { name: "Convidar colega" })).toBeInTheDocument();

    await userEvent.keyboard("{Escape}");
    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("button", { name: "Mais ações" })).toBeNull());
    expect(screen.getByRole("button", { name: "Transferir" })).toBeInTheDocument();
  });

  it("telefone deitado continua no desenho de celular; tablet deitado, não", () => {
    const deitado = (largura: number, altura: number) => {
      vi.stubGlobal("screen", { width: largura, height: altura });
      return { estreita: false, toque: true, avisos: new Set<() => void>() };
    };
    montar(ESTADOS.minha!, { matchMedia: deitado(844, 390) });
    expect(screen.getByRole("button", { name: "Mais ações" })).toBeInTheDocument();
    cleanup();
    montar(ESTADOS.minha!, { matchMedia: deitado(1133, 744) });
    expect(screen.queryByRole("button", { name: "Mais ações" })).toBeNull();
  });
});

describe("ações que pedem confirmação, abertas pela folha", () => {
  const abrirFolha = async () => {
    await userEvent.click(screen.getByRole("button", { name: "Mais ações" }));
    return screen.getByTestId("folha-de-acoes");
  };

  it("Arquivar: a folha fecha, a confirmação fica e só ela executa", async () => {
    montar(ESTADOS["aberta sem dono"]!);
    const folha = await abrirFolha();
    await userEvent.click(within(folha).getByRole("button", { name: "Arquivar" }));
    expect(screen.queryByTestId("folha-de-acoes")).toBeNull();
    const dialogo = await screen.findByRole("alertdialog");
    expect(h.patch).not.toHaveBeenCalled();
    await userEvent.click(within(dialogo).getByRole("button", { name: "Arquivar" }));
    await waitFor(() => expect(h.patch).toHaveBeenCalledTimes(1));
  });

  it("Convidar: o diálogo é da própria ação e abre por cima da folha", async () => {
    montar(ESTADOS.minha!);
    const folha = await abrirFolha();
    await userEvent.click(within(folha).getByRole("button", { name: "Convidar" }));
    expect(await screen.findByRole("dialog", { name: "Convidar colega" })).toBeInTheDocument();
  });

  it("Lembrar: o menu abre sem fechar a folha, e a escolha fecha as duas", async () => {
    montar(ESTADOS.minha!);
    const folha = await abrirFolha();
    await userEvent.click(within(folha).getByRole("button", { name: "Lembrar" }));
    const itens = await screen.findAllByRole("menuitem");
    expect(screen.getByTestId("folha-de-acoes")).toBeInTheDocument();
    await userEvent.click(itens[0]!);
    await waitFor(() => expect(screen.queryByTestId("folha-de-acoes")).toBeNull());
    expect(h.post.mock.calls.length + h.patch.mock.calls.length).toBe(1);
  });

  it("Buscar: chama a busca e a folha sai da frente", async () => {
    const { onBuscar } = montar(ESTADOS.minha!);
    const folha = await abrirFolha();
    await userEvent.click(within(folha).getByRole("button", { name: "Buscar nesta conversa" }));
    expect(onBuscar).toHaveBeenCalledTimes(1);
    expect(screen.queryByTestId("folha-de-acoes")).toBeNull();
  });
});
