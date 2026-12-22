/**
 * COMPOSER NO CELULAR (D-257): abaixo de `sm`, no visual antigo, os ícones
 * secundários (anexo, emoji, modelos, sugerir resposta) ficam atrás do "Mais" e
 * o campo de texto não divide a linha com eles. O jsdom não aplica CSS, então a
 * prova é pelas classes que decidem o layout: o grupo é `hidden sm:contents`
 * (some no celular, vira "sem caixa" no desktop) e o "Mais" é `sm:hidden`.
 */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ComponentProps } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const deps = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn(), toastSuccess: vi.fn() }));

// A borda de rede: é o que a consulta compartilhada do rascunho lê e o que o
// botão de ícone escreve. O resto do caminho é real.
vi.mock("@/lib/api/client", () => ({ apiClient: { get: deps.get, post: deps.post } }));
vi.mock("@/hooks/i18n/useT", () => ({ useT: () => (texto: string) => texto }));
vi.mock("sonner", () => ({
  toast: { success: deps.toastSuccess, error: vi.fn(), warning: vi.fn() },
}));

// Filhos irrelevantes para a faixa: mesma lista de placeholders dos outros
// testes do compositor.
vi.mock("@/components/inbox/composer/TemplateMenu", () => ({
  resolveSlash: () => ({ open: false, query: "" }),
  TemplateMenu: () => null,
}));
vi.mock("@/components/inbox/composer/MentionMenu", () => ({
  resolverMencao: () => null,
  opcoesDeMencao: () => [],
  MentionMenu: () => null,
}));
vi.mock("@/components/inbox/composer/AttachMenu", () => ({
  AttachMenu: () => <button type="button" aria-label="Anexar" />,
}));
vi.mock("@/components/inbox/composer/AttachmentPreviewDialog", () => ({
  AttachmentPreviewDialog: () => null,
}));
vi.mock("@/components/inbox/composer/ContactPickerDialog", () => ({
  ContactPickerDialog: () => null,
}));
vi.mock("@/components/inbox/composer/AudioRecorder", () => ({ AudioRecorder: () => null }));
vi.mock("@/components/inbox/composer/EmojiButton", () => ({
  EmojiButton: () => <button type="button" aria-label="Emoji" />,
}));
vi.mock("@/components/inbox/composer/BarraDeRecursos", () => ({ BarraDeRecursos: () => null }));
vi.mock("@/hooks/inbox/useSendMessage", () => ({
  useSendMessage: () => ({ mutate: vi.fn(), isPending: false }),
}));
vi.mock("@/hooks/inbox/useCreateNote", () => ({
  useCreateNote: () => ({ mutate: vi.fn(), isPending: false }),
}));
vi.mock("@/hooks/inbox/useUploadMedia", () => ({
  useUploadMedia: () => ({ mutateAsync: vi.fn(), isPending: false }),
}));
vi.mock("@/hooks/inbox/useMessageTemplates", () => ({
  useMessageTemplates: () => ({ data: [], isLoading: false }),
  // Sem grupo (#3245): a barra e o slash-menu são os de antes dos grupos, que é
  // o caminho que estes casos medem.
  useGruposDeRespostas: () => ({ data: [] }),
}));
vi.mock("@/hooks/inbox/useAssignableMembers", () => ({
  useAssignableMembers: () => ({ data: [] }),
}));
vi.mock("@/lib/inbox/clipboard-image", () => ({ imagemDoClipboard: () => null }));
vi.mock("@/lib/notifications/mentions", () => ({
  embutirMencoes: (body: string) => body,
  podarMencoesDaEdicao: vi.fn((_antes: string, _depois: string, m: unknown) => m),
  podarMencoes: (_texto: string, m: unknown) => m,
  resolverMencao: () => null,
}));
vi.mock("@/lib/messaging/contact-card", () => ({ resolveSharedContact: vi.fn() }));

import { ProvedorDoRedesign } from "@/lib/redesign/contexto";
import { Composer } from "./Composer";

function renderComposer({ texto, redesign = false }: { texto?: string; redesign?: boolean } = {}) {
  deps.get.mockResolvedValue({ data: { drafts: [] } });
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <ProvedorDoRedesign ligado={redesign}>
        <Composer conversationId="conv-1" contactName="Rafael" initialDraft={texto} />
      </ProvedorDoRedesign>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  deps.get.mockReset();
  deps.post.mockReset();
});

describe("Composer em tela estreita (D-257)", () => {
  it("os ícones secundários moram no grupo do 'Mais'; o campo e o Mais ficam fora dele", async () => {
    renderComposer();
    const grupo = (await screen.findByLabelText("Sugerir resposta")).closest("[data-composer-secundarios]");
    expect(grupo, "sem o grupo dos secundários").not.toBeNull();

    for (const nome of ["Anexar", "Emoji", "Mensagens rápidas e modelos", "Sugerir resposta"]) {
      expect(grupo!.contains(screen.getByLabelText(nome)), `${nome} fora do grupo`).toBe(true);
    }
    const campo = screen.getByLabelText("Mensagem");
    expect(grupo!.contains(campo)).toBe(false);
    expect(grupo!.contains(screen.getByLabelText("Mais"))).toBe(false);
  });

  it("fechado: o grupo some abaixo de sm e vira `contents` de sm em diante; o Mais só existe abaixo de sm", async () => {
    renderComposer();
    const mais = await screen.findByLabelText("Mais");
    const grupo = document.querySelector("[data-composer-secundarios]")!;
    expect(grupo.className).toContain("hidden");
    expect(grupo.className).toContain("sm:contents");
    expect(grupo.className).not.toContain("order-first");
    expect(mais.className).toContain("sm:hidden");
    expect(mais.getAttribute("aria-expanded")).toBe("false");
  });

  it("clicar em Mais abre a linha dos secundários acima do campo, e o campo continua presente", async () => {
    renderComposer();
    await userEvent.click(await screen.findByLabelText("Mais"));
    const grupo = document.querySelector("[data-composer-secundarios]")!;
    expect(grupo.className).toContain("order-first");
    expect(grupo.className).toContain("basis-full");
    expect(grupo.className).not.toMatch(/(^|\s)hidden(\s|$)/);
    expect(screen.getByLabelText("Mais").getAttribute("aria-expanded")).toBe("true");
    expect(screen.getByLabelText("Mensagem")).toBeTruthy();
  });
});

describe("Composer em tablet com o menu aberto (oficial #6134)", () => {
  it("visual antigo: a linha quebra em qualquer largura, e campo e Enviar descem juntos", async () => {
    renderComposer({ texto: "oi" });
    const campo = await screen.findByLabelText("Mensagem");
    const grupo = campo.parentElement!;
    const linha = grupo.parentElement!;

    expect(linha.contains(document.querySelector("[data-composer-secundarios]"))).toBe(true);
    expect(linha).toHaveClass("flex-wrap");
    expect(linha.className).not.toContain("flex-nowrap");
    expect(screen.getByLabelText("Enviar").parentElement).toBe(grupo);
    expect(grupo).toHaveClass("grow", "min-w-0", "basis-[8.25rem]");
    expect(campo).toHaveClass("min-w-20");
    // O alvo de toque não encolheu para caber.
    expect(screen.getByLabelText("Enviar")).toHaveClass("h-11", "w-11", "shrink-0");
  });

  it("redesign: campo e Enviar continuam filhos diretos da caixa, que o CSS dele exige", async () => {
    renderComposer({ texto: "oi", redesign: true });
    const caixa = (await screen.findByLabelText("Mensagem")).parentElement!;
    expect(caixa).toHaveAttribute("data-rd-chat", "caixa");
    expect(screen.getByLabelText("Enviar").parentElement).toBe(caixa);
  });
});
