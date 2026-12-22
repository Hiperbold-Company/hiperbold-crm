import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const post = vi.hoisted(() => vi.fn());
const toast = vi.hoisted(() => ({ success: vi.fn(), warning: vi.fn(), error: vi.fn() }));
vi.mock("@/lib/api/client", () => ({ apiClient: { post, get: vi.fn() } }));
vi.mock("sonner", () => ({ toast }));
vi.mock("@/hooks/contacts/useContactTagVocabulary", () => ({
  useContactTagVocabulary: (org: string | null) => ({ data: org ? ["VIP", "Boleto"] : undefined }),
}));

import { EtiquetarConversasEmLote, type ContatoDoLote } from "@/components/inbox/EtiquetarConversasEmLote";

const contato = (n: number, extra: Partial<ContatoDoLote> = {}): ContatoDoLote => ({
  id: `c-${n}`,
  tags: [],
  fora: false,
  ...extra,
});

function montar(contatos: ContatoDoLote[], conversas = contatos.length) {
  const onFeito = vi.fn();
  render(
    <QueryClientProvider client={new QueryClient()}>
      <EtiquetarConversasEmLote
        contatosDaSelecao={() => contatos}
        conversas={conversas}
        orgId="org"
        pendente={false}
        onFeito={onFeito}
      />
    </QueryClientProvider>,
  );
  fireEvent.click(screen.getByTestId("lote-etiquetar"));
  return onFeito;
}
const escrever = (v: string) =>
  fireEvent.change(screen.getByTestId("lote-etiqueta-input"), { target: { value: v } });

describe("etiquetar várias conversas de uma vez", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    post.mockImplementation(async (_url: string, corpo: { ids: string[] }) => ({
      data: { feitos: corpo.ids.length },
    }));
  });
  afterEach(() => cleanup());

  it("etiqueta os CONTATOS em partes, usa a grafia já conhecida e limpa a seleção", async () => {
    const onFeito = montar(Array.from({ length: 30 }, (_, i) => contato(i)), 32);
    expect(screen.getByRole("dialog")).toHaveTextContent("30 contatos");
    expect(screen.getByRole("dialog")).toHaveTextContent("Algumas conversas são do mesmo contato.");
    escrever("vip");
    fireEvent.click(screen.getByTestId("lote-etiqueta-confirmar"));
    await waitFor(() => expect(onFeito).toHaveBeenCalled());
    expect(post.mock.calls.map((c) => c[1].ids.length)).toEqual([25, 5]);
    expect(post.mock.calls[0]).toEqual([
      "/api/v1/contacts/bulk",
      expect.objectContaining({ action: "tag", op: "add", tag: "VIP" }),
    ]);
    expect(toast.success).toHaveBeenCalledWith("Etiqueta “VIP” adicionada a 30 contatos.");
  });

  it("contato bloqueado ou anonimizado não vai na chamada, e o aviso conta quantos ficaram", async () => {
    montar([contato(1), contato(2, { fora: true })]);
    escrever("VIP");
    fireEvent.click(screen.getByTestId("lote-etiqueta-confirmar"));
    await waitFor(() => expect(toast.warning).toHaveBeenCalledWith("Etiqueta aplicada a 1 de 2 contatos."));
    expect(post.mock.calls[0]![1].ids).toEqual(["c-1"]);
  });

  it("remover oferece só as etiquetas que os marcados têm; o clique preenche, não aplica", async () => {
    montar([contato(1, { tags: ["Frio"] }), contato(2, { tags: ["Frio"] })]);
    fireEvent.click(screen.getByTestId("lote-etiqueta-remove"));
    const sugestoes = screen.getAllByTestId("lote-etiqueta-sugestao");
    expect(sugestoes.map((s) => s.textContent)).toEqual(["Frio· 2"]);
    fireEvent.click(sugestoes[0]!);
    expect(post).not.toHaveBeenCalled();
    fireEvent.click(screen.getByTestId("lote-etiqueta-confirmar"));
    await waitFor(() => expect(post.mock.calls[0]?.[1]).toMatchObject({ op: "remove", tag: "Frio" }));
  });

  it("falhou: o diálogo fica aberto com o texto e a seleção não se perde", async () => {
    post.mockRejectedValue(new Error("rede"));
    const onFeito = montar([contato(1)]);
    escrever("VIP");
    fireEvent.click(screen.getByTestId("lote-etiqueta-confirmar"));
    expect(await screen.findByRole("alert")).toBeInTheDocument();
    expect(screen.getByTestId("lote-etiqueta-input")).toHaveValue("VIP");
    expect(onFeito).not.toHaveBeenCalled();
  });
});
