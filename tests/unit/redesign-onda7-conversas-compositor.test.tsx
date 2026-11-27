/**
 * ONDA 7 DO REDESIGN — Conversas: o compositor igual ao protótipo v49.
 *
 * Desligada: o compositor sai como sempre (sem dica ao lado das abas, sem o
 * "Enviar" com texto quando o campo está vazio, microfone no lugar do envio).
 * Ligada: dica de teclado ao lado de Responder/Nota interna, microfone na
 * fileira de ferramentas, "Sugerir resposta" com rótulo e "Enviar" sempre
 * visível (desabilitado sem texto, habilitado com texto).
 */
import { describe, it, expect, vi, afterEach } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";

import { ProvedorDoRedesign } from "@/lib/redesign/contexto";

// `vi.mock` é hoisted para o topo do arquivo: os spies têm de nascer no mesmo
// escopo, senão a factory enxerga a const antes da inicialização.
const { sendMutate, noteMutate, toastWarning } = vi.hoisted(() => ({
  sendMutate: vi.fn(),
  noteMutate: vi.fn(),
  toastWarning: vi.fn(),
}));


vi.mock("@/hooks/i18n/useT", () => ({
  useT: () => ((s: string) => s),
}));

// Mensagem agendada (migration 1017): o compositor agenda pelo hook próprio; aqui só o envio na hora importa.
vi.mock("@/hooks/inbox/useMensagensAgendadas", () => ({ useAgendarMensagem: () => ({ mutate: vi.fn(), isPending: false }) }));
vi.mock("@/hooks/inbox/useSendMessage", () => ({
  useSendMessage: () => ({ mutate: sendMutate, isPending: false }),
}));

vi.mock("@/hooks/inbox/useCreateNote", () => ({
  useCreateNote: () => ({ mutate: noteMutate, isPending: false }),
}));

vi.mock("@/hooks/inbox/useUploadMedia", () => ({
  useUploadMedia: () => ({ mutateAsync: vi.fn(), isPending: false }),
}));

// A consulta do rascunho assistido (issue #3027) mora num hook próprio, e este
// arquivo não monta `QueryClientProvider`: mockar aqui é o mesmo tratamento que
// outros hooks do compositor recebem. O bloco passa a ser decidido por
// `sugestao` (o mesmo sinal do painel), e quem prova a decisão é
// `Composer.sugestao.test.tsx`, com o painel REAL montado sobre uma consulta
// de verdade.
vi.mock("@/hooks/inbox/useRascunhoAssistido", () => ({
  useRascunhoAssistido: () => ({ sugestao: undefined, invalidar: () => {} }),
}));

vi.mock("@/hooks/inbox/useAssignableMembers", () => ({
  useAssignableMembers: () => ({ data: [] }),
}));

vi.mock("@/hooks/inbox/useMessageTemplates", () => ({
  useMessageTemplates: () => ({ data: [], isLoading: false }),
  // Sem grupo (#3245): a barra e o slash-menu são os de antes dos grupos, que é
  // o caminho que estes casos medem.
  useGruposDeRespostas: () => ({ data: [] }),
}));

vi.mock("sonner", () => ({
  toast: { success: vi.fn(), error: vi.fn(), warning: toastWarning },
}));

vi.mock("@/lib/inbox/clipboard-image", () => ({
  imagemDoClipboard: vi.fn(() => null),
}));

vi.mock("@/lib/notifications/mentions", () => ({
  embutirMencoes: vi.fn((body: string) => body),
  podarMencoesDaEdicao: vi.fn((_antes: string, _depois: string, m: unknown) => m),
  podarMencoes: vi.fn((_texto: string, m: unknown) => m),
  resolverMencao: vi.fn(() => null),
}));

vi.mock("@/lib/messaging/contact-card", () => ({
  resolveSharedContact: vi.fn(),
}));

// Os filhos do compositor são render de tela: o que este teste mede é o corpo que
// SAI do `handleSubmit`, então cada um vira um placeholder sem comportamento.
vi.mock("@/components/inbox/composer/ReplyReviewPanel", () => ({
  ReplyReviewPanel: () => null,
}));
// Os dois lados da assistência viram placeholders aqui: este arquivo mede o
// corpo que SAI do `handleSubmit`, e o `DraftReplyButton` real traria uma
// `useMutation` (e o `QueryClient` que este arquivo não monta) para dentro da
// medição. A decisão de qual dos dois aparece — com o painel e o botão REAIS —
// é medida em `Composer.sugestao.test.tsx`.
vi.mock("@/components/inbox/composer/DraftReplyButton", () => ({
  DraftReplyButton: ({ comRotulo }: { comRotulo?: boolean }) => (
    <button type="button" data-testid="sugerir" data-com-rotulo={String(Boolean(comRotulo))} />
  ),
}));
vi.mock("@/components/inbox/composer/TemplateMenu", () => ({
  resolveSlash: (text: string) => {
    if (!text.startsWith("/")) return { open: false, query: "" };
    const rest = text.slice(1);
    if (/\s/.test(rest)) return { open: false, query: "" };
    return { open: true, query: rest };
  },
  TemplateMenu: () => null,
}));
vi.mock("@/components/inbox/composer/MentionMenu", () => ({
  resolverMencao: () => null,
  opcoesDeMencao: () => [],
  MentionMenu: () => null,
}));
vi.mock("@/components/inbox/composer/AttachMenu", () => ({
  AttachMenu: () => null,
}));
vi.mock("@/components/inbox/composer/AttachmentPreviewDialog", () => ({
  AttachmentPreviewDialog: () => null,
}));
vi.mock("@/components/inbox/composer/ContactPickerDialog", () => ({
  ContactPickerDialog: () => null,
}));
vi.mock("@/components/inbox/composer/AudioRecorder", () => ({
  AudioRecorder: ({ discreto }: { discreto?: boolean }) => (
    <button type="button" data-testid="microfone" data-discreto={String(Boolean(discreto))} />
  ),
}));
vi.mock("@/components/inbox/composer/EmojiButton", () => ({
  EmojiButton: () => null,
}));

import { Composer } from "@/components/inbox/Composer";

function montar(ligado: boolean) {
  return render(
    <ProvedorDoRedesign ligado={ligado}>
      <Composer conversationId="conv-1" initialDraft="" contactName="Maria" contactDisplayName={null} />
    </ProvedorDoRedesign>,
  );
}

afterEach(cleanup);

describe("compositor do redesign (onda 7)", () => {
  it("desligada: nenhuma peça nova no DOM", () => {
    const { container } = montar(false);
    expect(container.querySelector("[data-rd-chat]")).toBeNull();
    expect(screen.queryByText("Enter envia · Shift+Enter quebra linha")).toBeNull();
    expect(screen.getByTestId("microfone").dataset.discreto).toBe("false");
    expect(screen.getByTestId("sugerir").dataset.comRotulo).toBe("false");
    expect(screen.queryByRole("button", { name: "Enviar" })).toBeNull();
  });

  it("ligada: dica ao lado das abas, fora da pílula das abas", () => {
    const { container } = montar(true);
    const dica = container.querySelector('[data-rd-chat="dica"]') as HTMLElement;
    expect(dica.textContent).toBe("Enter envia · Shift+Enter quebra linha");
    const linha = container.querySelector('[data-rd-chat="modos-linha"]')!;
    expect(linha.contains(dica)).toBe(true);
    expect(container.querySelector('[data-rd-chat="modos"]')!.contains(dica)).toBe(false);
  });

  it("ligada: na nota a dica diz que Enter salva a nota", () => {
    const { container } = montar(true);
    fireEvent.click(screen.getByText("Nota interna"));
    expect(container.querySelector('[data-rd-chat="dica"]')!.textContent).toBe(
      "Enter salva a nota · Shift+Enter quebra linha",
    );
  });

  it("ligada: microfone discreto e Sugerir com rótulo ficam na fileira de ferramentas", () => {
    montar(true);
    expect(screen.getByTestId("microfone").dataset.discreto).toBe("true");
    expect(screen.getByTestId("sugerir").dataset.comRotulo).toBe("true");
  });

  it("ligada: Enviar sempre visível, desabilitado sem texto e habilitado com texto", () => {
    montar(true);
    const enviar = screen.getByRole("button", { name: "Enviar" }) as HTMLButtonElement;
    expect(enviar.disabled).toBe(true);
    expect(enviar.textContent).toContain("Enviar");
    fireEvent.change(screen.getByRole("textbox"), { target: { value: "Oi" } });
    expect((screen.getByRole("button", { name: "Enviar" }) as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: "Enviar" }));
    expect(sendMutate).toHaveBeenCalledTimes(1);
  });
});
