/**
 * Agendar com arquivo (migration 1302): a prévia agenda em vez de enviar, o
 * arquivo sobe só no clique, e sem o arquivo no ar a agendada não nasce.
 */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

const post = vi.hoisted(() => vi.fn());
const subir = vi.hoisted(() => vi.fn());
vi.mock("@/lib/api/client", () => ({ apiClient: { get: vi.fn(async () => ({ data: [] })), post, patch: vi.fn() } }));
vi.mock("@/components/feedback/ApiErrorToast", () => ({ showApiError: vi.fn() }));
vi.mock("@/hooks/i18n/useT", () => ({ useT: () => (texto: string) => texto }));
vi.mock("@/hooks/inbox/useUploadMedia", () => ({ useUploadMedia: () => ({ mutateAsync: subir, isPending: false }) }));
vi.mock("@/hooks/inbox/useRascunhoAssistido", () => ({
  useRascunhoAssistido: () => ({ sugestao: undefined, invalidar: () => {} }),
}));
vi.mock("@/hooks/inbox/useAssignableMembers", () => ({ useAssignableMembers: () => ({ data: [] }) }));
vi.mock("@/hooks/inbox/useMessageTemplates", () => ({
  useMessageTemplates: () => ({ data: [], isLoading: false }),
  useGruposDeRespostas: () => ({ data: [] }),
}));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn(), warning: vi.fn() } }));
vi.mock("@/components/inbox/composer/DraftReplyButton", () => ({ DraftReplyButton: () => null }));
vi.mock("@/components/inbox/composer/AudioRecorder", () => ({ AudioRecorder: () => null }));
vi.mock("@/components/inbox/composer/EmojiButton", () => ({ EmojiButton: () => null }));
vi.mock("@/components/inbox/composer/AgendarMensagem", () => ({
  AgendarMensagemButton: ({ onEscolher }: { onEscolher: (quando: Date, repeticao: null) => void }) => (
    <button type="button" onClick={() => onEscolher(new Date(Date.now() + 3_600_000), null)}>
      Escolher horário
    </button>
  ),
  SeloDeAgendamento: () => null,
}));

import { toast } from "sonner";

import { Composer } from "./Composer";

const pdf = new File(["x"], "Orçamento.pdf", { type: "application/pdf" });
const campo = () => screen.getByRole("textbox", { name: "Mensagem" }) as HTMLTextAreaElement;

async function agendandoCom(...arquivos: File[]) {
  const { container } = render(<Composer conversationId="c1" />, {
    wrapper: ({ children }) => (
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        {children}
      </QueryClientProvider>
    ),
  });
  await userEvent.click(screen.getByRole("button", { name: "Escolher horário" }));
  fireEvent.change(campo(), { target: { value: "Segue o orçamento" } });
  const entradas = container.querySelectorAll('input[type="file"]');
  fireEvent.change(entradas[entradas.length - 1]!, { target: { files: arquivos } });
}

beforeEach(() => {
  vi.clearAllMocks();
  post.mockResolvedValue({ data: { id: "s1" } });
  subir.mockResolvedValue({
    storage_path: "o/c1/out-1.pdf",
    media_filename: "Orçamento.pdf",
    media_mime: "application/pdf",
    media_size_bytes: 1,
    kind: "document",
  });
});

describe("agendar com arquivo", () => {
  it("o texto do campo vira legenda; nada sobe antes do clique; o clique agenda e não envia", async () => {
    await agendandoCom(pdf);
    const previa = within(screen.getByRole("dialog"));
    expect(previa.getByLabelText("Legenda")).toHaveProperty("value", "Segue o orçamento");
    expect(subir).not.toHaveBeenCalled();
    await userEvent.click(previa.getByRole("button", { name: "Agendar" }));
    await waitFor(() => expect(post).toHaveBeenCalledTimes(1));
    expect(post.mock.calls[0]![0]).toBe("/api/v1/conversations/c1/scheduled-messages");
    expect(post.mock.calls[0]![1]).toMatchObject({
      body: "Segue o orçamento",
      anexo: { storage_path: "o/c1/out-1.pdf", media_filename: "Orçamento.pdf" },
    });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("falha ao subir: avisa na prévia e a agendada não é criada", async () => {
    subir.mockRejectedValueOnce(new Error("rede"));
    await agendandoCom(pdf);
    await userEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Agendar" }));
    expect((await screen.findByRole("alert")).textContent).toBe("Não foi possível enviar o arquivo. Tente de novo.");
    expect(post).not.toHaveBeenCalled();
  });

  it("tipo que não se agenda é recusado e o texto fica no campo", async () => {
    await agendandoCom(new File(["x"], "video.mp4", { type: "video/mp4" }));
    expect(toast.error).toHaveBeenCalledWith("Não dá para agendar este tipo");
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(campo().value).toBe("Segue o orçamento");
  });
});
