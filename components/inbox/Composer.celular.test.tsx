/**
 * COMPOSER NO CELULAR: abaixo de `md` o campo é UMA linha ("+", campo e
 * microfone ou Enviar) e o resto mora na área que o "+" abre. O risco que estes
 * casos seguram é a nota interna ir para o cliente. No computador, a linha de
 * ferramentas de sempre. (Medida em pixels fica na spec `atender-pelo-celular`.)
 */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const deps = vi.hoisted(() => ({
  get: vi.fn(),
  post: vi.fn(),
  toastSuccess: vi.fn(),
  enviar: vi.fn(),
  anotar: vi.fn(),
}));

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
vi.mock("@/components/inbox/composer/AttachmentPreviewDialog", () => ({
  AttachmentPreviewDialog: () => null,
}));
vi.mock("@/components/inbox/composer/ContactPickerDialog", () => ({
  ContactPickerDialog: () => null,
}));
vi.mock("@/components/inbox/composer/BarraDeRecursos", () => ({ BarraDeRecursos: () => null }));
vi.mock("@/hooks/inbox/useSendMessage", () => ({
  useSendMessage: () => ({ mutate: deps.enviar, isPending: false }),
}));
vi.mock("@/hooks/inbox/useCreateNote", () => ({
  useCreateNote: () => ({ mutate: deps.anotar, isPending: false }),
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

function renderComposer({
  texto,
  redesign = false,
  janelaFechada,
}: { texto?: string; redesign?: boolean; janelaFechada?: string } = {}) {
  deps.get.mockResolvedValue({ data: { drafts: [] } });
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <ProvedorDoRedesign ligado={redesign}>
        <Composer conversationId="conv-1" contactName="Rafael" initialDraft={texto} janelaFechada={janelaFechada} />
      </ProvedorDoRedesign>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  deps.get.mockReset();
  deps.post.mockReset();
  deps.enviar.mockReset();
  deps.anotar.mockReset();
});

/** Celular: só a consulta de largura responde sim; o ponteiro é o que o caso pedir. */
function noCelular() {
  vi.stubGlobal("matchMedia", (q: string) => ({
    matches: q === "(max-width: 767px)",
    media: q,
    addEventListener: () => {},
    removeEventListener: () => {},
  }));
}

afterEach(() => vi.unstubAllGlobals());

const botao = (name: string) => screen.queryByRole("button", { name });

describe.each([
  ["visual atual", false],
  ["redesign", true],
])("Composer no celular: uma linha só (%s)", (_nome, redesign) => {
  beforeEach(noCelular);

  it("a linha tem o +, o campo e o microfone; o resto só aparece com o + aberto", async () => {
    renderComposer({ redesign });
    const linha = (await screen.findByLabelText("Mensagem")).closest("[data-composer-linha]")!;
    expect([...linha.querySelectorAll("button")].map((b) => b.getAttribute("aria-label"))).toEqual([
      "Mais opções",
      "Sugerir resposta",
      "Gravar áudio",
    ]);
    // As abas saem: quem diz o modo é a faixa da nota.
    expect(botao("Responder")).toBeNull();

    const fechados = ["Mensagens rápidas e modelos", "Agendar mensagem", "Nota interna", "Documento", "Contato", "Produto do catálogo"];
    for (const nome of fechados) expect(botao(nome), `${nome} à vista com o + fechado`).toBeNull();
    // Os seletores de arquivo ficam sempre montados: um seletor desmontado no
    // meio do toque não abre nada.
    expect(document.querySelectorAll('input[type="file"]')).toHaveLength(2);

    await userEvent.click(botao("Mais opções")!);
    expect(botao("Mais opções")).toHaveAttribute("aria-expanded", "true");
    for (const nome of [...fechados, "Emoji"]) expect(botao(nome), `${nome} sumiu do celular`).not.toBeNull();
  });

  it("o microfone vira Enviar com texto, e volta com o campo vazio", async () => {
    renderComposer({ redesign });
    const campo = await screen.findByLabelText("Mensagem");
    expect(botao("Gravar áudio")).not.toBeNull();
    expect(botao("Enviar")).toBeNull();
    await userEvent.type(campo, "oi");
    expect(botao("Enviar")).toBeEnabled();
    expect(botao("Gravar áudio")).toBeNull();
    await userEvent.clear(campo);
    expect(botao("Gravar áudio")).not.toBeNull();
    expect(botao("Enviar")).toBeNull();
  });

  it("tocar no campo fecha a área do +", async () => {
    renderComposer({ redesign });
    await userEvent.click((await screen.findByRole("button", { name: "Mais opções" })));
    await userEvent.click(screen.getByLabelText("Mensagem"));
    expect(botao("Mais opções")).toHaveAttribute("aria-expanded", "false");
    expect(botao("Nota interna")).toBeNull();
  });

  it("nota interna: a faixa avisa, o texto dela sai como nota e nunca como mensagem", async () => {
    renderComposer({ redesign });
    const campo = await screen.findByLabelText("Mensagem");
    await userEvent.type(campo, "Olá, tudo bem?");
    await userEvent.click(botao("Mais opções")!);
    await userEvent.click(botao("Nota interna")!);

    expect(screen.getByTestId("faixa-da-nota")).toHaveTextContent("Nota interna · só o time vê");
    expect(campo, "a resposta em curso entrou na nota").toHaveValue("");
    await userEvent.type(campo, "cliente pediu desconto");

    // Sair pelo X não leva a nota para o campo que fala com o cliente.
    await userEvent.click(botao("Voltar a responder ao cliente")!);
    expect(screen.queryByTestId("faixa-da-nota")).toBeNull();
    expect(campo).toHaveValue("Olá, tudo bem?");
    await userEvent.click(botao("Enviar")!);
    expect(deps.enviar.mock.calls[0]![0]).toMatchObject({ body: "Olá, tudo bem?", type: "text" });
    expect(deps.anotar).not.toHaveBeenCalled();

    // E a nota continua onde estava.
    await userEvent.click(botao("Mais opções")!);
    await userEvent.click(botao("Nota interna")!);
    expect(campo).toHaveValue("cliente pediu desconto");
    await userEvent.click(botao("Enviar")!);
    expect(deps.anotar.mock.calls[0]![0]).toMatchObject({ body: "cliente pediu desconto" });
    expect(deps.enviar).toHaveBeenCalledTimes(1);
  });

  it("a nota que falhou volta para a nota, e a resposta em curso não se mistura", async () => {
    renderComposer({ redesign });
    const campo = await screen.findByLabelText("Mensagem");
    await userEvent.click(botao("Mais opções")!);
    await userEvent.click(botao("Nota interna")!);
    await userEvent.type(campo, "segredo");
    await userEvent.click(botao("Enviar")!);
    await userEvent.click(botao("Voltar a responder ao cliente")!);
    await userEvent.type(campo, "bom dia");

    act(() => deps.anotar.mock.calls[0]![1].onError(new Error("rede")));
    expect(screen.getByTestId("faixa-da-nota")).toBeInTheDocument();
    expect(campo).toHaveValue("segredo");
    await userEvent.click(botao("Voltar a responder ao cliente")!);
    expect(campo).toHaveValue("bom dia");
  });

  it("a resposta que falhou enquanto se escreve uma nota não entra na nota", async () => {
    renderComposer({ redesign });
    const campo = await screen.findByLabelText("Mensagem");
    await userEvent.type(campo, "bom dia");
    await userEvent.click(botao("Enviar")!);
    await userEvent.click(botao("Mais opções")!);
    await userEvent.click(botao("Nota interna")!);
    await userEvent.type(campo, "segredo");

    act(() => deps.enviar.mock.calls[0]![1].onError(new Error("rede")));
    expect(campo).toHaveValue("segredo");
    await userEvent.click(botao("Voltar a responder ao cliente")!);
    expect(campo).toHaveValue("bom dia");
  });

  it("janela de 24 h fechada: a resposta trava, mas a nota interna continua ao alcance", async () => {
    renderComposer({ redesign, janelaFechada: "Janela fechada" });
    expect(await screen.findByLabelText("Mensagem")).toBeDisabled();
    await userEvent.click(botao("Mais opções")!);
    expect(botao("Documento")).toBeDisabled();
    await userEvent.click(botao("Nota interna")!);
    expect(screen.getByLabelText("Mensagem")).toBeEnabled();
  });
});

describe("Composer no computador: nada mudou", () => {
  it("abas, ferramentas na linha e nenhum + de celular", async () => {
    renderComposer();
    const grupo = (await screen.findByLabelText("Sugerir resposta")).closest("[data-composer-secundarios]")!;
    for (const nome of ["Anexar", "Emoji", "Mensagens rápidas e modelos", "Agendar mensagem"]) {
      expect(grupo.contains(botao(nome)), `${nome} fora do grupo`).toBe(true);
    }
    expect(botao("Responder")).not.toBeNull();
    expect(botao("Nota interna")).not.toBeNull();
    expect(botao("Mais opções")).toBeNull();
    expect(document.querySelector("[data-composer-linha]")).toBeNull();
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
