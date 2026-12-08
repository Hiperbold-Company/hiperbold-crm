import { act, renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { ApiError } from "@/lib/api/types";

const post = vi.hoisted(() => vi.fn());
vi.mock("@/lib/api/client", () => ({ apiClient: { post: (...a: unknown[]) => post(...a) } }));

import { erroDaBuscaDe, useBuscarDadosDaEmpresa } from "./useBuscarDadosDaEmpresa";

const api = (status: number, code: string, details?: Record<string, unknown>) =>
  new ApiError(status, code, details, "req-1");

beforeEach(() => post.mockReset());

describe("erroDaBuscaDe — o mapa de erros da rota", () => {
  it("traduz cada código da rota", () => {
    expect(erroDaBuscaDe(api(429, "enrichment_limite_org"))).toEqual({ codigo: "limite_org" });
    // O teto por hora tem código próprio: a tela não pode dizer "tente amanhã".
    expect(erroDaBuscaDe(api(429, "enrichment_limite_hora"))).toEqual({ codigo: "limite_hora" });
    expect(erroDaBuscaDe(api(429, "enrichment_limite_hora", { retry_after_segundos: 754 }))).toEqual({
      codigo: "limite_hora",
      retry_after_segundos: 754,
    });
    // fora de 1..3600, não inteiro ou de outro tipo: ignora o prazo
    for (const v of [0, 3601, 12.5, "600", null]) {
      expect(erroDaBuscaDe(api(429, "enrichment_limite_hora", { retry_after_segundos: v }))).toEqual({ codigo: "limite_hora" });
    }
    expect(erroDaBuscaDe(api(429, "enrichment_limite_contato", { proxima_busca_em: "2026-12-11T00:00:00.000Z" }))).toEqual({
      codigo: "limite_contato",
      proxima_busca_em: "2026-12-11T00:00:00.000Z",
    });
    expect(erroDaBuscaDe(api(422, "enrichment_sem_dados", { motivo: "sem_chave_e_sem_email" }))).toEqual({
      codigo: "sem_dados",
      motivo: "sem_chave_e_sem_email",
    });
    expect(erroDaBuscaDe(api(409, "enrichment_em_andamento"))).toEqual({ codigo: "em_andamento" });
    expect(erroDaBuscaDe(api(502, "enrichment_falhou"))).toEqual({ codigo: "falhou" });
    expect(erroDaBuscaDe(new Error("rede"))).toEqual({ codigo: "falhou" });
  });
});

describe("useBuscarDadosDaEmpresa", () => {
  it("busca com o prazo longo, chama onSucesso e limpa o erro ao buscar de novo", async () => {
    post.mockRejectedValueOnce(api(502, "enrichment_falhou")).mockResolvedValueOnce({ data: {} });
    const onSucesso = vi.fn();
    const { result } = renderHook(() => useBuscarDadosDaEmpresa({ contactId: "c1", onSucesso }));

    await act(async () => result.current.buscar());
    expect(result.current.erroDaBusca).toEqual({ codigo: "falhou" });
    expect(result.current.buscando).toBe(false);
    expect(onSucesso).not.toHaveBeenCalled();

    await act(async () => result.current.buscar({ atualizar: true }));
    expect(result.current.erroDaBusca).toBeNull();
    expect(onSucesso).toHaveBeenCalledTimes(1);
    expect(post).toHaveBeenLastCalledWith(
      "/api/v1/contacts/c1/enriquecimento",
      { atualizar: true },
      { timeoutMs: 70_000 },
    );
  });

  it("descarta o resultado que chega depois de trocar de contato", async () => {
    let soltar!: () => void;
    post.mockImplementationOnce(() => new Promise<void>((r) => (soltar = r)));
    const onSucesso = vi.fn();
    const { result, rerender } = renderHook(({ id }) => useBuscarDadosDaEmpresa({ contactId: id, onSucesso }), {
      initialProps: { id: "c1" },
    });

    act(() => void result.current.buscar());
    await waitFor(() => expect(result.current.buscando).toBe(true));

    rerender({ id: "c2" });
    await waitFor(() => expect(result.current.buscando).toBe(false));

    await act(async () => soltar());
    expect(onSucesso).not.toHaveBeenCalled();
    expect(result.current.buscando).toBe(false);
    expect(result.current.erroDaBusca).toBeNull();
  });

  it("409: segue buscando e relê o resumo a cada 5 s", async () => {
    vi.useFakeTimers();
    try {
      post.mockRejectedValueOnce(api(409, "enrichment_em_andamento"));
      const onReler = vi.fn();
      const { result } = renderHook(() => useBuscarDadosDaEmpresa({ contactId: "c1", onSucesso: vi.fn(), onReler }));

      await act(async () => result.current.buscar());
      expect(result.current.buscando).toBe(true);
      expect(result.current.erroDaBusca).toBeNull();

      await act(async () => void vi.advanceTimersByTime(10_000));
      expect(onReler).toHaveBeenCalledTimes(2);

      await act(async () => void vi.advanceTimersByTime(65_000));
      expect(result.current.buscando).toBe(false);
      expect(result.current.erroDaBusca).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });
});
