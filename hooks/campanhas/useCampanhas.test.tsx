/** O aviso de que a duplicação saiu sem a imagem chega à tela. A rede é o único dublê (além do toast). */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook } from "@testing-library/react";
import { createElement, type ReactNode } from "react";
import { toast } from "sonner";
import { afterEach, describe, expect, it, vi } from "vitest";

import { useAcaoDeCampanha } from "./useCampanhas";

vi.mock("sonner", () => ({ toast: { error: vi.fn(), warning: vi.fn(), info: vi.fn() } }));

afterEach(() => {
  vi.unstubAllGlobals();
  vi.mocked(toast.warning).mockClear();
});

async function duplicar(data: Record<string, unknown>) {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => new Response(JSON.stringify({ data }), { status: 200 })),
  );
  const cliente = new QueryClient();
  const { result } = renderHook(() => useAcaoDeCampanha("c1"), {
    wrapper: ({ children }: { children: ReactNode }) =>
      createElement(QueryClientProvider, { client: cliente }, children),
  });
  await act(async () => {
    await result.current.mutateAsync({ acao: "duplicar" });
  });
}

describe("duplicar campanha pela tela", () => {
  it("avisa quando a cópia saiu sem a imagem", async () => {
    await duplicar({ id: "c2", sem_imagem: true });
    expect(toast.warning).toHaveBeenCalledWith(
      "A imagem da campanha original não existe mais. A cópia foi criada sem imagem.",
    );
  });

  it("não avisa nada quando a imagem veio junto", async () => {
    await duplicar({ id: "c2" });
    expect(toast.warning).not.toHaveBeenCalled();
  });
});
