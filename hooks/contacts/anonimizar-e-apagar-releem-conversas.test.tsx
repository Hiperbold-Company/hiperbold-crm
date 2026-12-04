import { describe, expect, it, vi } from "vitest";
import { renderHook, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";

import { useAnonymizeContact } from "@/hooks/contacts/useAnonymizeContact";
import { useDeleteContact } from "@/hooks/contacts/useDeleteContact";

/**
 * LGPD no Chat (patch 2.10.2): o cabeçalho e a lateral da conversa leem o
 * contato EMBUTIDO na conversa (`conversation.contacts`). Anonimizar ou apagar
 * pela ficha tem de fazer a lista e a conversa aberta relerem, senão o nome e o
 * telefone antigos ficam na tela até um F5. A fronteira dublada é a rede.
 */

vi.mock("@/lib/api/client", () => ({
  apiClient: {
    post: vi.fn(async () => ({ data: { contact_id: "c1", action: "anonymized" } })),
    delete: vi.fn(async () => ({})),
  },
}));

function preparar() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  // Conversas já em cache, como no Chat aberto.
  qc.setQueryData(["conversations", "mine"], [{ id: "cv1" }]);
  qc.setQueryData(["conversation", "cv1"], { id: "cv1" });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={qc}>{children}</QueryClientProvider>
  );
  return { qc, wrapper };
}

const invalidada = (qc: QueryClient, key: unknown[]) => qc.getQueryState(key)?.isInvalidated === true;

describe("anonimizar e apagar o contato relêem as conversas", () => {
  it("anonimizar invalida a lista de conversas e a conversa aberta", async () => {
    const { qc, wrapper } = preparar();
    const { result } = renderHook(() => useAnonymizeContact(), { wrapper });
    result.current.mutate({ contact_id: "c1" } as Parameters<typeof result.current.mutate>[0]);
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(invalidada(qc, ["conversations", "mine"])).toBe(true);
    expect(invalidada(qc, ["conversation", "cv1"])).toBe(true);
  });

  it("apagar invalida a lista de conversas e a conversa aberta", async () => {
    const { qc, wrapper } = preparar();
    const { result } = renderHook(() => useDeleteContact(), { wrapper });
    result.current.mutate("c1");
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(invalidada(qc, ["conversations", "mine"])).toBe(true);
    expect(invalidada(qc, ["conversation", "cv1"])).toBe(true);
  });
});
