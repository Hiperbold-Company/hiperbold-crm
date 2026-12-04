/**
 * A URL assinada da imagem vale 300 s: a tela aberta a renova antes de vencer,
 * e para de renovar quando sai.
 */
import { act, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { RENOVAR_A_URL_A_CADA_MS, useUrlDaImagemDaCampanha } from "./useUrlDaImagemDaCampanha";

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("useUrlDaImagemDaCampanha", () => {
  it("⭐ renova a URL antes dos 300 s e para ao desmontar", async () => {
    vi.useFakeTimers();
    let n = 0;
    const fetchMock = vi.fn(async (_url: string) => {
      n += 1;
      const url = `https://assinada.test/${n}`;
      return { ok: true, json: async () => ({ data: { url } }) };
    });
    vi.stubGlobal("fetch", fetchMock);
    expect(RENOVAR_A_URL_A_CADA_MS).toBeLessThan(300_000);

    const { result, unmount } = renderHook(() => useUrlDaImagemDaCampanha("c1", "org/campanhas/c1/x.jpg"));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(result.current).toBe("https://assinada.test/1");

    await act(async () => {
      await vi.advanceTimersByTimeAsync(RENOVAR_A_URL_A_CADA_MS);
    });
    expect(result.current).toBe("https://assinada.test/2");
    expect(fetchMock).toHaveBeenCalledTimes(2);

    unmount();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(RENOVAR_A_URL_A_CADA_MS * 2);
    });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("sem imagem, não pede nada", () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    renderHook(() => useUrlDaImagemDaCampanha("c1", null));
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
