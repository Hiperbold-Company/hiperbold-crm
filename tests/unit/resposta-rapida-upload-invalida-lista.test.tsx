/**
 * Upload de imagem da resposta rápida (#2526) invalida `["message-templates"]`.
 *
 * Na prova pela tela do PR #2704, editar um template subindo imagem deixou a
 * lista em "Imagens 4" (eram 5 no banco) até recarregar: o caminho de edição
 * invalidava ANTES dos uploads. A invalidação mora no hook, que os dois
 * caminhos (criar e editar) usam.
 */
import { renderHook, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { afterEach, expect, it, vi } from "vitest";

const avisos = vi.hoisted(() => ({ error: vi.fn() }));
vi.mock("sonner", () => ({ toast: { error: avisos.error, warning: vi.fn(), info: vi.fn() } }));

import { useUploadTemplateMedia } from "@/hooks/templates/useUploadTemplateMedia";

afterEach(() => vi.restoreAllMocks());

it("upload que entrou invalida a lista de respostas rápidas", async () => {
  globalThis.fetch = vi.fn(async () => ({
    ok: true,
    status: 201,
    json: async () => ({ data: { midias: [] } }),
  })) as never;
  const qc = new QueryClient();
  const invalidar = vi.spyOn(qc, "invalidateQueries");
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={qc}>{children}</QueryClientProvider>
  );

  const { result } = renderHook(() => useUploadTemplateMedia(), { wrapper });
  await result.current.mutateAsync({ templateId: "tpl-1", file: new File([new Uint8Array([1])], "a.jpg") });

  await waitFor(() => expect(invalidar).toHaveBeenCalledWith({ queryKey: ["message-templates"] }));
});

it("rede parada: o upload é abortado no prazo e a pessoa vê o erro", async () => {
  // O prazo real é de 2 minutos; aqui o sinal é um que o teste dispara.
  const prazo = new AbortController();
  const pedirPrazo = vi.spyOn(AbortSignal, "timeout").mockReturnValue(prazo.signal);
  globalThis.fetch = vi.fn(
    (_url: string, init: RequestInit) =>
      new Promise((_ok, falha) => {
        init.signal!.addEventListener("abort", () => falha(init.signal!.reason));
      }),
  ) as never;
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={new QueryClient()}>{children}</QueryClientProvider>
  );
  const { result } = renderHook(() => useUploadTemplateMedia(), { wrapper });
  const envio = result.current.mutateAsync({ templateId: "tpl-1", file: new File([new Uint8Array([1])], "a.jpg") });
  const recusa = expect(envio).rejects.toMatchObject({ name: "TimeoutError" });
  await waitFor(() => expect(globalThis.fetch).toHaveBeenCalled());
  prazo.abort(new DOMException("prazo", "TimeoutError"));
  await recusa;
  expect(pedirPrazo).toHaveBeenCalledWith(120_000);
  expect(avisos.error).toHaveBeenCalledTimes(1);
});
