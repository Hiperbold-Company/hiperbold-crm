/**
 * `?lead=` com o quadro já no cache (#2995).
 *
 * O staleTime global é de 30 s. Quem está no quadro, vai para a ficha do
 * contato e clica em "Abrir negócio" volta com o quadro FRESCO no cache: sem
 * buscar de novo, o `?lead=` nunca chega à rota, o negócio encerrado antigo não
 * vem e o dossiê não abre. A prova de tela por `page.goto` (cache vazio) não
 * alcança esse caminho; este teste alcança.
 */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const get = vi.hoisted(() => vi.fn());
const canal = vi.hoisted(() => ({ entregar: (_p: unknown) => {} }));

vi.mock("@/lib/api/client", () => ({ apiClient: { get } }));
vi.mock("@/hooks/realtime/useRealtimeChannel", () => ({
  useRealtimeChannel: (o: { onChange: (p: unknown) => void }) => {
    canal.entregar = o.onChange;
    return { status: "SUBSCRIBED", ultimaEntrega: null };
  },
}));
vi.mock("@/hooks/realtime/useRefetchDeSeguranca", () => ({
  useRefetchDeSeguranca: () => undefined,
}));

import { chaveDoQuadro, useBoard } from "@/hooks/kanban/useBoard";
import { liberarEcoLocal, marcarEcoLocal } from "@/lib/kanban/local-echo";
import { makeQueryClient } from "@/lib/query/client";

const PIPE = "pipe-1";

function clienteComQuadroFresco(): QueryClient {
  const qc = makeQueryClient();
  qc.setQueryData(chaveDoQuadro(PIPE), { pipeline: { id: PIPE }, stages: [], leads: [] });
  return qc;
}

function envolver(qc: QueryClient) {
  return ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={qc}>{children}</QueryClientProvider>
  );
}

describe("useBoard — `?lead=` com o quadro no cache", () => {
  it("⭐ busca de novo, com o `?lead=`, mesmo com o quadro fresco no cache", async () => {
    get.mockReset().mockResolvedValue({ data: { pipeline: { id: PIPE }, stages: [], leads: [] } });

    renderHook(() => useBoard(PIPE, "perdido-90"), { wrapper: envolver(clienteComQuadroFresco()) });

    await waitFor(() => expect(get).toHaveBeenCalledTimes(1));
    expect(get).toHaveBeenCalledWith(`/api/v1/pipelines/${PIPE}/board?lead=perdido-90`);
  });

  it("sem `?lead=`, o quadro fresco segue vindo do cache — a leitura de hoje", async () => {
    get.mockReset().mockResolvedValue({ data: { pipeline: { id: PIPE }, stages: [], leads: [] } });

    const { result } = renderHook(() => useBoard(PIPE), {
      wrapper: envolver(clienteComQuadroFresco()),
    });

    await waitFor(() => expect(result.current.data).toBeDefined());
    expect(get).not.toHaveBeenCalled();
  });
});

describe("useBoard — ganhos e perdidos (21/12/2026)", () => {
  it("⭐ sem a escolha, pede o quadro sem os fechados; trocar a escolha relê COM eles, na mesma chave", async () => {
    get.mockReset().mockResolvedValue({ data: { pipeline: { id: PIPE }, stages: [], leads: [] } });
    const qc = makeQueryClient();

    const { rerender } = renderHook(
      ({ incluir }: { incluir: boolean }) => useBoard(PIPE, null, { incluirFechados: incluir }),
      { wrapper: envolver(qc), initialProps: { incluir: false } },
    );
    await waitFor(() => expect(get).toHaveBeenCalledTimes(1));
    expect(get).toHaveBeenLastCalledWith(`/api/v1/pipelines/${PIPE}/board`);

    rerender({ incluir: true });
    await waitFor(() => expect(get).toHaveBeenCalledTimes(2));
    expect(get).toHaveBeenLastCalledWith(`/api/v1/pipelines/${PIPE}/board?incluir_fechados=1`);
    // A chave é a de sempre: useMoveCard e companhia continuam achando o quadro.
    expect(qc.getQueryData(chaveDoQuadro(PIPE))).toBeDefined();
  });

  const quadroDe = (url: string) => ({
    data: { pipeline: { id: PIPE }, stages: [], leads: [], ganhos_e_perdidos_ocultos: !url.includes("incluir_fechados") },
  });

  it.each([
    ["exibir", [true], false],
    ["exibir, esconder", [true, false], true],
    ["exibir, esconder, exibir", [true, false, true], false],
  ])("⭐ clique com a PRIMEIRA leitura no ar (%s): o quadro final é o da última escolha", async (_n, cliques, ocultos) => {
    const pendentes: Array<() => void> = [];
    get.mockReset().mockImplementation(
      (url: string) => new Promise((ok) => pendentes.push(() => ok(quadroDe(url)))),
    );
    const { result, rerender } = renderHook(
      ({ incluir }: { incluir: boolean }) => useBoard(PIPE, null, { incluirFechados: incluir }),
      { wrapper: envolver(makeQueryClient()), initialProps: { incluir: false } },
    );
    await waitFor(() => expect(get).toHaveBeenCalledTimes(1));
    for (const incluir of cliques as boolean[]) rerender({ incluir });
    await act(async () => {
      await new Promise((ok) => setTimeout(ok, 20));
    });
    // Todas respondem, a mais antiga por último.
    await act(async () => {
      for (const responder of pendentes.reverse()) responder();
    });
    await waitFor(() => expect(result.current.data).toBeDefined());
    expect((result.current.data as { ganhos_e_perdidos_ocultos?: boolean }).ganhos_e_perdidos_ocultos).toBe(ocultos);
    expect(result.current.isFetching).toBe(false);
  });

  it("⭐ escolha guardada que chega junto com a liberação do quadro: UMA leitura, já com os fechados", async () => {
    get.mockReset().mockImplementation(async (url: string) => quadroDe(url));
    const { result, rerender } = renderHook(
      (o: { enabled: boolean; incluirFechados: boolean }) => useBoard(PIPE, null, o),
      { wrapper: envolver(makeQueryClient()), initialProps: { enabled: false, incluirFechados: false } },
    );
    rerender({ enabled: true, incluirFechados: true });
    await waitFor(() => expect(result.current.data).toBeDefined());
    await act(async () => {
      await new Promise((ok) => setTimeout(ok, 20));
    });
    expect(get.mock.calls.map((c) => c[0])).toEqual([`/api/v1/pipelines/${PIPE}/board?incluir_fechados=1`]);
  });
});

describe("useBoard — releituras por evento de outra pessoa", () => {
  const evento = (id: string) => ({ eventType: "UPDATE", new: { id, updated_at: "2026-12-21T10:00:00Z", stage_id: "e1" } });
  const avancar = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));

  beforeEach(() => {
    vi.useFakeTimers();
    get.mockReset().mockResolvedValue({ data: { pipeline: { id: PIPE }, stages: [], leads: [] } });
  });
  afterEach(() => vi.useRealTimers());

  async function abrir() {
    const r = renderHook(() => useBoard(PIPE), { wrapper: envolver(makeQueryClient()) });
    await avancar(10);
    expect(get).toHaveBeenCalledTimes(1);
    return r;
  }

  it("⭐ 50 eventos seguidos: a primeira na hora, uma no fim da janela, e mais nenhuma", async () => {
    await abrir();
    act(() => canal.entregar(evento("l-0")));
    await avancar(10);
    expect(get).toHaveBeenCalledTimes(2);
    for (let i = 1; i < 50; i++) act(() => canal.entregar(evento(`l-${i}`)));
    await avancar(500);
    expect(get).toHaveBeenCalledTimes(2);
    await avancar(1_000);
    expect(get).toHaveBeenCalledTimes(3);
    await avancar(5_000);
    expect(get).toHaveBeenCalledTimes(3);
    // Passada a janela, um evento novo volta a reler na hora.
    act(() => canal.entregar(evento("l-x")));
    await avancar(10);
    expect(get).toHaveBeenCalledTimes(4);
  });

  it("quadro que demora mais que a janela: a leitura no ar termina, e a do último evento sai depois", async () => {
    await abrir();
    get.mockImplementation(
      () => new Promise((ok) => setTimeout(() => ok({ data: { pipeline: { id: PIPE }, stages: [], leads: [] } }), 3_000)),
    );
    act(() => canal.entregar(evento("l-1")));
    await avancar(100);
    act(() => canal.entregar(evento("l-2")));
    await avancar(2_500);
    expect(get).toHaveBeenCalledTimes(2);
    await avancar(2_000);
    expect(get).toHaveBeenCalledTimes(3);
  });

  it("evento durante a primeira leitura: outra sai depois dela", async () => {
    get.mockImplementation(
      () => new Promise((ok) => setTimeout(() => ok({ data: { pipeline: { id: PIPE }, stages: [], leads: [] } }), 300)),
    );
    await abrir();
    act(() => canal.entregar(evento("l-1")));
    await avancar(1_500);
    expect(get).toHaveBeenCalledTimes(2);
  });

  it("o eco do próprio arrasto continua sem recarregar", async () => {
    await abrir();
    marcarEcoLocal("meu");
    act(() => canal.entregar(evento("meu")));
    await avancar(200);
    expect(get).toHaveBeenCalledTimes(1);
    liberarEcoLocal("meu");
  });
});
