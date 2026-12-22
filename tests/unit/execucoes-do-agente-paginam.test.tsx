/**
 * A aba Execuções mostrava só a primeira página, embora a rota já pagine por
 * cursor. Aqui a tabela e o hook rodam de verdade; só a rede e o realtime são
 * dublês.
 */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import "@testing-library/jest-dom/vitest";

const get = vi.hoisted(() => vi.fn());
vi.mock("@/lib/api/client", () => ({ apiClient: { get } }));
vi.mock("@/hooks/realtime/useRealtimeChannel", () => ({ useRealtimeChannel: () => {} }));

import { RunsTable } from "@/app/app/ai/agents/[id]/_components/RunsTable";

function linha(id: string, latency_ms: number) {
  return {
    id,
    status: "completed",
    is_dry_run: false,
    tokens_in: 1,
    tokens_out: 1,
    latency_ms,
    steps_count: null,
    started_at: "2026-12-01T12:00:00.000Z",
  };
}

function montar() {
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <RunsTable agentId="a1" active />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  get.mockReset();
  get.mockImplementation(async (url: string) =>
    url.includes("cursor=c2")
      ? { data: [linha("velha", 222)], meta: { cursor: null, has_more: false } }
      : { data: [linha("nova", 111)], meta: { cursor: "c2", has_more: true } },
  );
});

describe("paginação das execuções", () => {
  it("vai para a página anterior pelo cursor da rota e volta", async () => {
    montar();
    await screen.findByText("111ms");

    fireEvent.click(screen.getByRole("button", { name: "Próxima página" }));
    await screen.findByText("222ms");
    expect(get).toHaveBeenLastCalledWith("/api/v1/ai/agents/a1/runs?limit=25&cursor=c2");
    expect(screen.getByRole("button", { name: "Próxima página" })).toBeDisabled();

    fireEvent.click(screen.getByRole("button", { name: "Página anterior" }));
    await screen.findByText("111ms");
  });

  it("com uma página só, não mostra navegação", async () => {
    get.mockImplementation(async () => ({
      data: [linha("unica", 111)],
      meta: { cursor: null, has_more: false },
    }));
    montar();
    await screen.findByText("111ms");
    expect(screen.queryByRole("button", { name: "Próxima página" })).toBeNull();
  });
});
