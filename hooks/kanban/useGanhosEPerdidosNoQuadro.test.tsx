import { act, renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it } from "vitest";

import { chaveDosGanhosEPerdidos } from "@/lib/kanban/ganhos-e-perdidos";
import { useGanhosEPerdidosNoQuadro } from "./useGanhosEPerdidosNoQuadro";

/**
 * Ganho e Perdido nascem ESCONDIDOS (decisão de 21/12/2026), e a escolha de
 * exibir sobrevive ao F5 — por pessoa e por funil.
 */
describe("useGanhosEPerdidosNoQuadro", () => {
  beforeEach(() => {
    window.localStorage.clear();
  });

  it("sem nada gravado, esconde — e fica pronto depois de ler o navegador", () => {
    const { result } = renderHook(() => useGanhosEPerdidosNoQuadro("u-1", "p-1"));
    expect(result.current.exibir).toBe(false);
    expect(result.current.pronto).toBe(true);
  });

  it("lê o 'exibir' gravado para ESTA pessoa e ESTE funil", () => {
    window.localStorage.setItem(chaveDosGanhosEPerdidos("u-1", "p-1"), "exibir");
    expect(renderHook(() => useGanhosEPerdidosNoQuadro("u-1", "p-1")).result.current.exibir).toBe(true);
    // Outro funil e outra pessoa seguem no padrão.
    expect(renderHook(() => useGanhosEPerdidosNoQuadro("u-1", "p-2")).result.current.exibir).toBe(false);
    expect(renderHook(() => useGanhosEPerdidosNoQuadro("u-2", "p-1")).result.current.exibir).toBe(false);
  });

  it("alternar grava no navegador nos dois sentidos e sobrevive a remontar", () => {
    const chave = chaveDosGanhosEPerdidos("u-1", "p-1");
    const { result, unmount } = renderHook(() => useGanhosEPerdidosNoQuadro("u-1", "p-1"));
    act(() => result.current.alternar());
    expect(result.current.exibir).toBe(true);
    expect(window.localStorage.getItem(chave)).toBe("exibir");
    unmount();
    const outra = renderHook(() => useGanhosEPerdidosNoQuadro("u-1", "p-1"));
    expect(outra.result.current.exibir).toBe(true);
    act(() => outra.result.current.alternar());
    expect(outra.result.current.exibir).toBe(false);
    expect(window.localStorage.getItem(chave)).toBeNull();
  });

  it("usuário que chega depois: só fica pronto com ele, e o clique dado antes vale e é gravado", () => {
    const { result, rerender } = renderHook(({ u }: { u?: string }) => useGanhosEPerdidosNoQuadro(u, "p-1"), {
      initialProps: {} as { u?: string },
    });
    expect(result.current.pronto).toBe(false);
    act(() => result.current.alternar());
    expect(result.current.exibir).toBe(true);
    rerender({ u: "u-1" });
    expect(result.current).toMatchObject({ exibir: true, pronto: true });
    expect(window.localStorage.getItem(chaveDosGanhosEPerdidos("u-1", "p-1"))).toBe("exibir");
  });

  it("usuário que chega depois, sem clique: vale o que estava gravado", () => {
    window.localStorage.setItem(chaveDosGanhosEPerdidos("u-1", "p-1"), "exibir");
    const { result, rerender } = renderHook(({ u }: { u?: string }) => useGanhosEPerdidosNoQuadro(u, "p-1"), {
      initialProps: {} as { u?: string },
    });
    rerender({ u: "u-1" });
    expect(result.current).toMatchObject({ exibir: true, pronto: true });
  });

  it("trocar de funil relê a escolha do funil novo", () => {
    window.localStorage.setItem(chaveDosGanhosEPerdidos("u-1", "p-2"), "exibir");
    const { result, rerender } = renderHook(({ p }) => useGanhosEPerdidosNoQuadro("u-1", p), {
      initialProps: { p: "p-1" },
    });
    expect(result.current.exibir).toBe(false);
    rerender({ p: "p-2" });
    expect(result.current.exibir).toBe(true);
    expect(result.current.pronto).toBe(true);
  });
});
