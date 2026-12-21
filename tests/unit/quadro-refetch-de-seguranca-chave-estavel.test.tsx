import { QueryClientProvider } from "@tanstack/react-query";
import { renderHook } from "@testing-library/react";
import type { ReactNode } from "react";
import { expect, it, vi } from "vitest";

import { useBoard } from "@/hooks/kanban/useBoard";
import { makeQueryClient } from "@/lib/query/client";

/**
 * O irmão de `inbox-refetch-de-seguranca-chave-estavel`: uma chave recriada a
 * cada render reinicia o intervalo do refetch de segurança, e num quadro que
 * redesenha a conferência nunca roda (#1527).
 */
const chaves: (readonly unknown[])[] = [];
vi.mock("@/hooks/realtime/useRefetchDeSeguranca", () => ({
  useRefetchDeSeguranca: ({ queryKey }: { queryKey: readonly unknown[] }) => {
    chaves.push(queryKey);
    return { divergencias: 0, ultimaDivergencia: null, ultimaVerificacao: null };
  },
}));
vi.mock("@/hooks/realtime/useRealtimeChannel", () => ({
  useRealtimeChannel: () => ({ status: "SUBSCRIBED", ultimaEntrega: { current: null } }),
}));
vi.mock("@/lib/api/client", () => ({ apiClient: { get: () => new Promise(() => {}) } }));

it("o quadro entrega ao refetch de segurança a mesma chave entre renders, e outra ao trocar de funil", () => {
  const qc = makeQueryClient();
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={qc}>{children}</QueryClientProvider>
  );
  const { rerender } = renderHook(({ id }) => useBoard(id), { wrapper, initialProps: { id: "p-1" } });
  rerender({ id: "p-1" });
  expect(chaves.length).toBeGreaterThanOrEqual(2);
  expect(chaves.at(-1)).toBe(chaves[0]);
  rerender({ id: "p-2" });
  expect(chaves.at(-1)).toEqual(["board", "p-2"]);
});
