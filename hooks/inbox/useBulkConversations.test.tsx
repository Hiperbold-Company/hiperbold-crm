/**
 * O LOTE DA INBOX VAI EM PEDAÇOS DE 20, E A TELA MOSTRA UM RESULTADO SÓ.
 *
 * A rota faz um item por vez; 100 conversas numa chamada só arriscavam passar do prazo da
 * tela. Aqui se mede o que sai para a rota e o que chega à pessoa.
 */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { toast } from "sonner";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { showApiError } from "@/components/feedback/ApiErrorToast";
import { apiClient } from "@/lib/api/client";

import { useBulkConversations } from "./useBulkConversations";

vi.mock("sonner", () => ({ toast: { success: vi.fn(), warning: vi.fn() } }));
vi.mock("@/hooks/i18n/useT", () => ({ useT: () => (s: string) => s }));
vi.mock("@/components/feedback/ApiErrorToast", () => ({ showApiError: vi.fn() }));
vi.mock("@/lib/api/client", () => ({ apiClient: { post: vi.fn() } }));

const post = vi.mocked(apiClient.post);
const ids = (n: number) => Array.from({ length: n }, (_, i) => `c-${i}`);
const idsDaChamada = (i: number) => (post.mock.calls[i]![1] as { ids: string[] }).ids;

/** A rota de verdade responde por item; aqui todos são feitos. */
const responder = async (_url: string, corpo: unknown) => {
  const { action, ids: pedidos } = corpo as { action: string; ids: string[] };
  return {
    data: {
      acao: action,
      teto: 100,
      total: pedidos.length,
      feitos: pedidos.length,
      recusados: 0,
      resultados: pedidos.map((id) => ({ id, feito: true })),
    },
  };
};

function montar() {
  const qc = new QueryClient({ defaultOptions: { mutations: { retry: false } } });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={qc}>{children}</QueryClientProvider>
  );
  return renderHook(() => useBulkConversations(), { wrapper }).result;
}

beforeEach(() => {
  vi.resetAllMocks();
  post.mockImplementation(responder as never);
});

describe("lote da Inbox em pedaços", () => {
  it("45 conversas: 3 chamadas, sem repetir nem perder ninguém, e um aviso só com o total", async () => {
    const lote = montar();
    await act(() => lote.current.mutateAsync({ ids: ids(45), action: "reactivate-bot" }));

    expect(post.mock.calls.map((_, i) => idsDaChamada(i).length)).toEqual([20, 20, 5]);
    expect(post.mock.calls.flatMap((_, i) => idsDaChamada(i))).toEqual(ids(45));
    expect(vi.mocked(toast.success).mock.calls).toEqual([["45 conversas atualizadas."]]);
    expect(toast.warning).not.toHaveBeenCalled();
  });

  it("o 2º pedaço falha: o 3º vai do mesmo jeito, e o aviso conta 25 feitas e 20 recusadas", async () => {
    post
      .mockImplementationOnce(responder as never)
      .mockRejectedValueOnce(new DOMException("timeout", "TimeoutError"));
    const lote = montar();
    const res = await act(() => lote.current.mutateAsync({ ids: ids(45), action: "reactivate-bot" }));

    expect(post).toHaveBeenCalledTimes(3);
    expect(res.data).toMatchObject({ total: 45, feitos: 25, recusados: 20 });
    expect(res.data.resultados.filter((x) => !x.feito).map((x) => x.id)).toEqual(ids(45).slice(20, 40));
    expect(vi.mocked(toast.warning).mock.calls).toEqual([
      [
        "25 atualizadas, 20 recusadas.",
        { description: "Sem resposta do servidor. Confira a conexão e tente de novo." },
      ],
    ]);
    expect(showApiError).not.toHaveBeenCalled();
  });

  it("todos os pedaços falham: é erro da chamada, uma vez, como com um pedaço só", async () => {
    post.mockRejectedValue(new Error("fora do ar"));
    const lote = montar();
    await act(() => lote.current.mutateAsync({ ids: ids(45), action: "close" }).catch(() => undefined));

    expect(showApiError).toHaveBeenCalledTimes(1);
    expect(toast.warning).not.toHaveBeenCalled();
    expect(lote.current.isPending).toBe(false);
  });

  it.each([1, 20])("%i conversa(s): continua uma chamada, sem progresso", async (n) => {
    const lote = montar();
    await act(() => lote.current.mutateAsync({ ids: ids(n), action: "reactivate-bot" }));
    expect(post).toHaveBeenCalledTimes(1);
    expect(idsDaChamada(0)).toEqual(ids(n));
    expect(lote.current.progresso).toBeNull();
  });

  it("um pedaço por vez, com o progresso; uma ação avulsa no meio não libera a barra", async () => {
    let soltar: () => void = () => undefined;
    const segura = new Promise<void>((r) => (soltar = r));
    post
      .mockImplementationOnce(responder as never)
      .mockImplementationOnce((async (u: string, c: unknown) => (await segura, responder(u, c))) as never);
    const lote = montar();
    act(() => lote.current.mutate({ ids: ids(100), action: "reactivate-bot" }));

    await waitFor(() => expect(lote.current.progresso).toEqual({ enviadas: 20, total: 100 }));
    expect(post).toHaveBeenCalledTimes(2);
    await act(() => lote.current.mutateAsync({ ids: ["avulsa"], action: "mark-read" }));
    expect(lote.current.isPending).toBe(true);

    await act(async () => soltar());
    await waitFor(() => expect(lote.current.isPending).toBe(false));
    expect(lote.current.progresso).toBeNull();
    expect(post).toHaveBeenCalledTimes(6);
  });
});
