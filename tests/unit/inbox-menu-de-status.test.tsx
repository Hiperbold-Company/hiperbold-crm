/**
 * O MENU "STATUS" DO INBOX — "Não lidos", "Aguardando resposta" e "Grupos".
 *
 * Os três filtros saíram da linha da busca (eram botões pressionáveis) e
 * entraram num menu ao lado dela, no estilo do seletor de etiquetas. O que este
 * arquivo mede pela tela montada:
 *   - a ordem das opções e a multisseleção (marcar não fecha o menu);
 *   - o gatilho se anuncia: "Status" sem nada, "Status · N" com N marcados;
 *   - cada opção continua mandando o MESMO parâmetro de antes à listagem e à
 *     contagem (`unread`, `awaiting_reply`, `is_group`);
 *   - teclado: o gatilho abre com Enter e tem `aria-expanded`.
 */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

const ORG = "00000000-0000-4000-8000-0000000000ab";

const get = vi.fn(async (url?: string) => {
  const u = url ?? "";
  if (u === "/api/v1/ai/automatico-ativo") return { data: { ativo: false } };
  if (u.startsWith("/api/v1/conversations/counts")) return { data: {} };
  if (u.startsWith("/api/v1/conversations?")) return { data: [], meta: { has_more: false, cursor: null } };
  return { data: [] };
});

vi.mock("@/lib/api/client", () => ({ apiClient: { get: (url: string) => get(url) } }));
vi.mock("@/components/feedback/ApiErrorToast", () => ({ showApiError: vi.fn() }));
vi.mock("@/lib/supabase/browser", () => ({
  prepareRealtimeAuthentication: vi.fn().mockResolvedValue(undefined),
  createClient: () => ({
    channel: () => ({ on: () => ({ subscribe: () => ({}) }), subscribe: () => ({}) }),
    removeChannel: () => {},
  }),
}));
vi.mock("next/navigation", () => ({
  usePathname: () => "/app/inbox",
  useRouter: () => ({ replace: vi.fn(), push: vi.fn() }),
  useSearchParams: () => new URLSearchParams(window.location.search),
}));
vi.mock("@/hooks/auth/AuthProvider", () => ({
  useAuth: () => ({ user: { id: "u-1", role: "admin" }, activeOrg: { orgId: ORG } }),
  usePermission: () => true,
}));
vi.mock("@/hooks/inbox/useMarkAsRead", () => ({ useMarkAsRead: () => undefined }));
vi.mock("@/hooks/inbox/useClaimConversation", () => ({
  useClaimConversation: () => ({ mutate: vi.fn(), isPending: false }),
}));
vi.mock("@/hooks/inbox/useCloseConversation", () => ({
  useCloseConversation: () => ({ mutate: vi.fn(), isPending: false }),
}));

import { InboxLayout } from "@/components/inbox/InboxLayout";

function montar() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <InboxLayout />
    </QueryClientProvider>,
  );
}

const urls = () => get.mock.calls.map((c) => String(c[0]));
// `hidden: true`: com o menu aberto, o Radix marca o resto da página com
// `aria-hidden` (menu modal), e o gatilho sai da árvore acessível consultada.
const gatilho = () => screen.getByRole("button", { name: /^Status/, hidden: true });

describe("inbox: o menu Status", () => {
  beforeEach(() => {
    get.mockClear();
    window.localStorage.clear();
    window.history.replaceState(null, "", "/app/inbox");
  });

  it("os botões soltos saíram da linha da busca", async () => {
    montar();
    await screen.findByRole("button", { name: /^Status/ });
    expect(screen.queryByRole("button", { name: "Não lidos" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Grupos" })).toBeNull();
  });

  it("abre com as três opções, nesta ordem, todas desmarcadas", async () => {
    const user = userEvent.setup({ delay: null });
    montar();
    await screen.findByRole("button", { name: /^Status/ });
    expect(gatilho()).toHaveTextContent(/^Status$/);
    expect(gatilho()).toHaveAttribute("aria-expanded", "false");
    await user.click(gatilho());
    expect(gatilho()).toHaveAttribute("aria-expanded", "true");
    const menu = await screen.findByRole("menu");
    const opcoes = within(menu).getAllByRole("menuitemcheckbox");
    expect(opcoes.map((o) => o.textContent?.trim())).toEqual([
      "Não lidos",
      "Aguardando resposta",
      "Grupos",
    ]);
    for (const o of opcoes) expect(o).toHaveAttribute("aria-checked", "false");
  });

  it("marcar \"Aguardando resposta\" filtra a lista e a contagem, e o menu continua aberto", async () => {
    const user = userEvent.setup({ delay: null });
    montar();
    await user.click(await screen.findByRole("button", { name: /^Status/ }));
    await user.click(await screen.findByRole("menuitemcheckbox", { name: "Aguardando resposta" }));

    await waitFor(() => {
      expect(urls().some((u) => u.startsWith("/api/v1/conversations?") && u.includes("awaiting_reply=true"))).toBe(true);
      expect(urls().some((u) => u.startsWith("/api/v1/conversations/counts") && u.includes("awaiting_reply=true"))).toBe(true);
    });
    expect(screen.getByRole("menuitemcheckbox", { name: "Aguardando resposta" })).toHaveAttribute(
      "aria-checked",
      "true",
    );
    expect(gatilho()).toHaveTextContent(/^Status\s*·\s*1$/);

    // Multisseleção: o segundo combina com o primeiro, sem reabrir o menu.
    await user.click(screen.getByRole("menuitemcheckbox", { name: "Não lidos" }));
    await waitFor(() =>
      expect(
        urls().some(
          (u) =>
            u.startsWith("/api/v1/conversations?") &&
            u.includes("awaiting_reply=true") &&
            u.includes("unread=true"),
        ),
      ).toBe(true),
    );
    expect(gatilho()).toHaveTextContent(/^Status\s*·\s*2$/);

    // Desmarcar volta a contagem.
    await user.click(screen.getByRole("menuitemcheckbox", { name: "Aguardando resposta" }));
    await waitFor(() => expect(gatilho()).toHaveTextContent(/^Status\s*·\s*1$/));
  });

  it("CONTROLE: sem marcar nada, nenhum pedido leva `awaiting_reply`", async () => {
    montar();
    await screen.findByRole("button", { name: /^Status/ });
    await waitFor(() => expect(urls().some((u) => u.startsWith("/api/v1/conversations?"))).toBe(true));
    expect(urls().some((u) => u.includes("awaiting_reply"))).toBe(false);
  });

  it("teclado: Enter no gatilho abre o menu", async () => {
    const user = userEvent.setup({ delay: null });
    montar();
    await screen.findByRole("button", { name: /^Status/ });
    gatilho().focus();
    await user.keyboard("{Enter}");
    expect(await screen.findByRole("menu")).toBeInTheDocument();
    expect(gatilho()).toHaveAttribute("aria-expanded", "true");
  });
});
