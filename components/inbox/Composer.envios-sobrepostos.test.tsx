/**
 * O TEXTO NÃO SOME quando dois envios se sobrepõem.
 *
 * Os hooks de envio são os REAIS: o defeito estava no TanStack Query só executar
 * os callbacks da última chamada, e um dublê do hook não o reproduz. O dublê é
 * a rede (`apiClient.post`), com promessas que o teste resolve na ordem que quer.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act, fireEvent, render, renderHook, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useState, type ReactNode } from "react";

const post = vi.hoisted(() => vi.fn());
vi.mock("@/lib/api/client", () => ({
  apiClient: { get: vi.fn(async () => ({ data: [] })), post, patch: vi.fn() },
}));
vi.mock("@/components/feedback/ApiErrorToast", () => ({ showApiError: vi.fn() }));
vi.mock("@/hooks/i18n/useT", () => ({ useT: () => (texto: string) => texto }));
vi.mock("@/hooks/inbox/useUploadMedia", () => ({
  useUploadMedia: () => ({ mutateAsync: vi.fn(), isPending: false }),
}));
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
// O calendário vira um botão: o que se mede é o que o compositor faz com o horário.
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
import { rotuloDoPlaceholder } from "./composer/rotulo-do-placeholder";
import { useAgendarMensagem } from "@/hooks/inbox/useMensagensAgendadas";
import { useSendMessage } from "@/hooks/inbox/useSendMessage";
import { MAX_MEDIA_BYTES } from "@/lib/messaging/media/types";

interface Pedido {
  url: string;
  body: { body?: string; reply_to_message_id?: string; sem_assinatura?: boolean };
  chave?: string;
  aceitar: () => Promise<void>;
  falhar: () => Promise<void>;
}
let pedidos: Pedido[] = [];

beforeEach(() => {
  pedidos = [];
  post.mockReset();
  post.mockImplementation((url: string, body: Pedido["body"], opcoes?: { idempotencyKey?: string }) => {
    return new Promise((resolve, reject) => {
      pedidos.push({
        url,
        body,
        chave: opcoes?.idempotencyKey,
        aceitar: () => act(async () => resolve({ data: { id: `m-${pedidos.length}`, ...body } })),
        falhar: () => act(async () => reject(new Error("rede caiu"))),
      });
    });
  });
});

function novoCliente() {
  return new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
}

function comCliente() {
  const qc = novoCliente();
  return ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={qc}>{children}</QueryClientProvider>
  );
}

const campo = () => screen.getByRole("textbox", { name: "Mensagem" }) as HTMLTextAreaElement;
const escrever = (texto: string) => fireEvent.change(campo(), { target: { value: texto } });
async function enviar(texto: string) {
  const antes = pedidos.length;
  escrever(texto);
  await userEvent.click(screen.getByRole("button", { name: "Enviar" }));
  await waitFor(() => expect(pedidos).toHaveLength(antes + 1));
}

// Cada caso usa conversas próprias: o depósito das falhas é de módulo.
let caso = 0;
let A = "";
let B = "";
beforeEach(() => {
  caso += 1;
  A = `conv-a-${caso}`;
  B = `conv-b-${caso}`;
});

describe("dois envios sobrepostos no compositor", () => {
  it("a falha do primeiro devolve o texto dele, acima do rascunho", async () => {
    render(<Composer conversationId={A} />, { wrapper: comCliente() });
    await enviar("primeira");
    await enviar("segunda");
    escrever("terceira");

    await pedidos[0]!.falhar();
    expect(campo().value).toBe("primeira\nterceira");
    await pedidos[1]!.aceitar();
    expect(campo().value).toBe("primeira\nterceira");
  });

  it.each([
    ["na ordem de envio", [0, 1]],
    ["na ordem invertida", [1, 0]],
  ])("as duas falham %s: voltam na ordem em que foram enviadas", async (_nome, ordem) => {
    render(<Composer conversationId={A} />, { wrapper: comCliente() });
    await enviar("A");
    await enviar("B");
    escrever("C");
    for (const i of ordem) await pedidos[i]!.falhar();
    expect(campo().value).toBe("A\nB\nC");
  });

  it("o que foi editado depois de voltar não é partido pela segunda falha", async () => {
    render(<Composer conversationId={A} />, { wrapper: comCliente() });
    await enviar("A");
    await enviar("B");
    escrever("C");
    await pedidos[0]!.falhar();
    escrever("Ax\nC");
    await pedidos[1]!.falhar();
    expect(campo().value).toBe("B\nAx\nC");
  });

  it("vale para a nota interna, que volta no modo nota", async () => {
    render(<Composer conversationId={A} />, { wrapper: comCliente() });
    await userEvent.click(screen.getByRole("button", { name: "Nota interna" }));
    const nota = async (texto: string) => {
      const antes = pedidos.length;
      escrever(texto);
      fireEvent.keyDown(campo(), { key: "Enter", ctrlKey: true });
      await waitFor(() => expect(pedidos).toHaveLength(antes + 1));
    };
    await nota("nota um");
    await nota("nota dois");
    await userEvent.click(screen.getByRole("button", { name: "Responder" }));
    await pedidos[0]!.falhar();
    expect(campo().value).toBe("nota um");
    expect(campo().placeholder).toContain("nota interna");
  });
});

describe("troca de conversa no meio do envio", () => {
  it.each([
    ["remontando o compositor (a chave do inbox)", true],
    ["sem remontar", false],
  ])("%s: nada cai no campo da outra conversa e o texto espera na própria", async (_n, remonta) => {
    const tela = (id: string) => <Composer key={remonta ? id : "fixo"} conversationId={id} />;
    const { rerender } = render(tela(A), { wrapper: comCliente() });
    await enviar("para o cliente A");
    await enviar("outra para A");
    rerender(tela(B));
    escrever("");
    await pedidos[0]!.falhar();
    await pedidos[1]!.falhar();
    expect(campo().value).toBe("");

    rerender(tela(A));
    expect(campo().value).toBe("para o cliente A\noutra para A");
    rerender(tela(B));
    rerender(tela(A));
    // Entregue uma vez só.
    expect(campo().value).not.toContain("para o cliente A\noutra para A\npara");
  });

  it("voltando antes da falha, o compositor novo recebe o texto", async () => {
    const tela = (id: string) => <Composer key={id} conversationId={id} />;
    const { rerender } = render(tela(A), { wrapper: comCliente() });
    await enviar("oi");
    rerender(tela(B));
    rerender(tela(A));
    await pedidos[0]!.falhar();
    expect(campo().value).toBe("oi");
    // Reenviar depois da troca leva a mesma chave: o primeiro pode ter saído.
    await userEvent.click(screen.getByRole("button", { name: "Enviar" }));
    await waitFor(() => expect(pedidos).toHaveLength(2));
    expect(pedidos[1]!.chave).toBe(pedidos[0]!.chave);
  });

  it("o sucesso atrasado de A não apaga a citação escolhida em B", async () => {
    const cancelar = vi.fn();
    const citada = (id: string) => ({ id, body: id, direction: "inbound" as const, type: "text", metadata: {} });
    const daA = citada("citada-a");
    const daB = citada("citada-b");
    const tela = (id: string, c: typeof daA) => (
      <Composer key={id} conversationId={id} respondendo={c} onCancelarResposta={cancelar} />
    );
    const { rerender } = render(tela(A, daA), { wrapper: comCliente() });
    await enviar("resposta");
    rerender(tela(B, daB));
    await pedidos[0]!.aceitar();
    expect(cancelar).not.toHaveBeenCalled();
  });
});

describe("citação escolhida enquanto a anterior sai", () => {
  const mensagem = (id: string) => ({ id, body: id, direction: "inbound" as const, type: "text", metadata: {} });
  function Editor() {
    const [citada, setCitada] = useState<ReturnType<typeof mensagem> | null>(mensagem("primeira-citada"));
    return (
      <>
        <button onClick={() => setCitada(mensagem("segunda-citada"))}>Escolher outra</button>
        <Composer conversationId={A} respondendo={citada} onCancelarResposta={() => setCitada(null)} />
      </>
    );
  }

  it("a nova citação continua e vai na próxima resposta", async () => {
    render(<Editor />, { wrapper: comCliente() });
    await enviar("um");
    await userEvent.click(screen.getByText("Escolher outra"));
    await pedidos[0]!.aceitar();
    expect(screen.getByText("segunda-citada")).toBeTruthy();
    await enviar("dois");
    expect(pedidos[1]!.body.reply_to_message_id).toBe("segunda-citada");
  });

  it("a citação enviada sai da caixa", async () => {
    render(<Editor />, { wrapper: comCliente() });
    await enviar("um");
    await pedidos[0]!.aceitar();
    expect(screen.queryByText("primeira-citada")).toBeNull();
  });
});

describe("agendamento que falha depois da troca de conversa", () => {
  it("volta com o texto E com o horário: o Enter não manda na hora", async () => {
    const tela = (id: string) => <Composer key={id} conversationId={id} />;
    const { rerender } = render(tela(A), { wrapper: comCliente() });
    await userEvent.click(screen.getByText("Escolher horário"));
    escrever("lembrete");
    await userEvent.click(screen.getByRole("button", { name: "Agendar" }));
    await waitFor(() => expect(pedidos).toHaveLength(1));
    rerender(tela(B));
    await pedidos[0]!.falhar();
    expect(screen.queryByRole("button", { name: "Agendar" })).toBeNull();

    rerender(tela(A));
    expect(campo().value).toBe("lembrete");
    await userEvent.click(screen.getByRole("button", { name: "Agendar" }));
    await waitFor(() => expect(pedidos).toHaveLength(2));
    expect(pedidos[1]!.url).toContain("scheduled-messages");
  });
});

describe("cada envio roda o seu callback", () => {
  it("useSendMessage: a falha do primeiro chama o onError dele", async () => {
    const { result } = renderHook(() => useSendMessage(), { wrapper: comCliente() });
    const falhou = vi.fn();
    const saiu = vi.fn();
    act(() => result.current.mutate({ conversation_id: A, body: "1" }, { onError: falhou }));
    act(() => result.current.mutate({ conversation_id: A, body: "2" }, { onSuccess: saiu }));
    await waitFor(() => expect(pedidos).toHaveLength(2));
    await pedidos[0]!.falhar();
    await pedidos[1]!.aceitar();
    expect(falhou).toHaveBeenCalledTimes(1);
    expect(saiu).toHaveBeenCalledTimes(1);
  });

  it("useAgendarMensagem: idem para dois agendamentos", async () => {
    const { result } = renderHook(() => useAgendarMensagem(), { wrapper: comCliente() });
    const falhou = vi.fn();
    const args = (body: string) => ({ conversationId: A, body, sendAt: new Date(), template: null, repeticao: null });
    act(() => result.current.mutate(args("1"), { onError: falhou }));
    act(() => result.current.mutate(args("2")));
    await waitFor(() => expect(pedidos).toHaveLength(2));
    await pedidos[0]!.falhar();
    expect(falhou).toHaveBeenCalledTimes(1);
  });
});

describe("anexo acima de 50 MB", () => {
  function soltar(tamanho: number) {
    const arquivo = new File(["x"], "grande.pdf", { type: "application/pdf" });
    Object.defineProperty(arquivo, "size", { value: tamanho });
    fireEvent.drop(screen.getByTestId("composer"), {
      dataTransfer: { types: ["Files"], files: [arquivo] },
    });
  }

  beforeEach(() => vi.mocked(toast.error).mockClear());

  it("é recusado na escolha, sem abrir a prévia", () => {
    render(<Composer conversationId={A} />, { wrapper: comCliente() });
    soltar(MAX_MEDIA_BYTES + 1);
    expect(toast.error).toHaveBeenCalledWith("O arquivo excede o limite de 50 MB.");
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("no teto exato é aceito", () => {
    render(<Composer conversationId={A} />, { wrapper: comCliente() });
    soltar(MAX_MEDIA_BYTES);
    expect(toast.error).not.toHaveBeenCalled();
    expect(screen.getByRole("dialog")).toBeTruthy();
  });
});

describe("placeholder numa linha no celular", () => {
  const largura = Object.getOwnPropertyDescriptor(Element.prototype, "clientWidth")!;
  afterEach(() => Object.defineProperty(Element.prototype, "clientWidth", largura));

  it("usa a frase curta quando o campo é estreito", () => {
    Object.defineProperty(Element.prototype, "clientWidth", { configurable: true, get: () => 140 });
    render(<Composer conversationId={A} />, { wrapper: comCliente() });
    expect(campo().placeholder).toBe("Mensagem…");
  });

  it("mantém a frase inteira quando cabe", () => {
    Object.defineProperty(Element.prototype, "clientWidth", { configurable: true, get: () => 600 });
    render(<Composer conversationId={A} />, { wrapper: comCliente() });
    expect(campo().placeholder).toBe("Escreva uma mensagem…");
  });

  it("corta com reticências quando nem a curta cabe", () => {
    expect(rotuloDoPlaceholder("Escreva uma mensagem…", "Mensagem…", 70)).toBe("Mensa…");
  });
});

describe("enviar sem assinatura", () => {
  const abrir = (props = {}) =>
    render(<Composer conversationId={A} assinaHumanos {...props} />, { wrapper: comCliente() });

  it("o Enviar comum não leva o campo; a opção do menu leva", async () => {
    abrir();
    await enviar("oi");
    expect(pedidos[0]!.body).not.toHaveProperty("sem_assinatura");
    escrever("CUPOM-10");
    await userEvent.click(screen.getByRole("button", { name: "Opções de envio" }));
    await userEvent.click(await screen.findByRole("menuitem", { name: /Enviar sem assinatura/ }));
    await waitFor(() => expect(pedidos).toHaveLength(2));
    expect(pedidos[1]!.body).toMatchObject({ body: "CUPOM-10", sem_assinatura: true });
  });

  it("Ctrl+Shift+Enter envia sem assinatura; Shift+Enter sozinho continua quebrando linha", async () => {
    abrir();
    escrever("CUPOM-10");
    fireEvent.keyDown(campo(), { key: "Enter", shiftKey: true });
    expect(pedidos).toHaveLength(0);
    fireEvent.keyDown(campo(), { key: "Enter", shiftKey: true, ctrlKey: true });
    await waitFor(() => expect(pedidos[0]?.body.sem_assinatura).toBe(true));
  });

  it("falhou: o texto volta armado, e o próximo Enviar continua sem assinatura; o X desarma", async () => {
    abrir();
    escrever("CUPOM-10");
    fireEvent.keyDown(campo(), { key: "Enter", shiftKey: true, metaKey: true });
    await waitFor(() => expect(pedidos).toHaveLength(1));
    await pedidos[0]!.falhar();
    expect(campo().value).toBe("CUPOM-10");
    await userEvent.click(screen.getByRole("button", { name: "Enviar sem assinatura" }));
    await waitFor(() => expect(pedidos).toHaveLength(2));
    expect(pedidos[1]!.body.sem_assinatura).toBe(true);
    // Mesmo envio, mesma chave: o servidor não manda duas vezes.
    expect(pedidos[1]!.chave).toBe(pedidos[0]!.chave);
    await pedidos[1]!.falhar();
    await userEvent.click(screen.getByRole("button", { name: "Voltar a enviar com assinatura" }));
    await userEvent.click(screen.getByRole("button", { name: "Enviar" }));
    await waitFor(() => expect(pedidos).toHaveLength(3));
    expect(pedidos[2]!.body).not.toHaveProperty("sem_assinatura");
  });

  it("a escolha feita pelo menu + vale para um envio só", async () => {
    abrir();
    await userEvent.click(screen.getByRole("button", { name: "Anexar" }));
    await userEvent.click(await screen.findByRole("button", { name: "Enviar sem assinatura" }));
    escrever("RASTREIO");
    await userEvent.click(screen.getByRole("button", { name: "Enviar sem assinatura" }));
    await waitFor(() => expect(pedidos[0]?.body.sem_assinatura).toBe(true));
    await enviar("oi");
    expect(pedidos[1]!.body).not.toHaveProperty("sem_assinatura");
  });

  it("sem a assinatura ligada, ou em nota interna, a opção não existe", async () => {
    abrir({ assinaHumanos: false });
    escrever("oi");
    expect(screen.queryByRole("button", { name: "Opções de envio" })).toBeNull();
    fireEvent.keyDown(campo(), { key: "Enter", shiftKey: true, ctrlKey: true });
    expect(pedidos).toHaveLength(0);
  });
});
