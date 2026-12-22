/**
 * 164 + 165 · Rodapé padrão das listas ("Mostrando x–y de N").
 *
 * Mede três coisas: o corte local prende a página ao intervalo quando a lista
 * encolhe; o rodapé some quando a lista cabe na menor página; e a marca v2
 * (`data-rd-paginacao`) só é escrita com o redesign ligado.
 */
import { act, cleanup, fireEvent, render, renderHook, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { PaginacaoNumerada } from "@/components/ui/paginacao-numerada";
import { RodapeDaLista } from "@/components/ui/rodape-da-lista";
import { usePaginaLocal } from "@/lib/paginacao/pagina-local";
import { ProvedorDoRedesign } from "@/lib/redesign/contexto";

vi.mock("@/hooks/i18n/useT", () => ({ useT: () => (s: string) => s }));

afterEach(cleanup);

const lista = (n: number) => Array.from({ length: n }, (_, i) => i + 1);

describe("usePaginaLocal", () => {
  it("corta a página pedida e conta o total", () => {
    const { result } = renderHook(() => usePaginaLocal(lista(57)));
    expect(result.current.visiveis).toEqual(lista(20));
    expect(result.current.totalDePaginas).toBe(3);
    act(() => result.current.setPagina(3));
    expect(result.current.visiveis).toEqual([41, 42, 43, 44, 45, 46, 47, 48, 49, 50, 51, 52, 53, 54, 55, 56, 57]);
  });

  it("lista que encolhe cai na última página que existe, nunca numa vazia", () => {
    const { result, rerender } = renderHook(({ itens }) => usePaginaLocal(itens), {
      initialProps: { itens: lista(45) },
    });
    act(() => result.current.setPagina(3));
    rerender({ itens: lista(40) });
    expect(result.current.pagina).toBe(2);
    expect(result.current.visiveis).toHaveLength(20);
  });

  it("trocar o tamanho volta para a primeira página", () => {
    const { result } = renderHook(() => usePaginaLocal(lista(120)));
    act(() => result.current.setPagina(4));
    act(() => result.current.setTamanho(50));
    expect(result.current.pagina).toBe(1);
    expect(result.current.visiveis).toHaveLength(50);
  });
});

function Lista({ n }: { n: number }) {
  const paginacao = usePaginaLocal(lista(n));
  return (
    <>
      <ul>
        {paginacao.visiveis.map((i) => (
          <li key={i}>{i}</li>
        ))}
      </ul>
      <RodapeDaLista paginacao={paginacao} />
    </>
  );
}

describe("<RodapeDaLista>", () => {
  it("some quando a lista cabe na menor página", () => {
    render(<Lista n={20} />);
    expect(screen.queryByTestId("paginacao")).toBeNull();
  });

  it("aparece com o resumo e navega", () => {
    render(<Lista n={21} />);
    expect(screen.getByTestId("paginacao-resumo").textContent).toBe("Mostrando 1–20 de 21");
    fireEvent.click(screen.getByRole("button", { name: "Próxima página" }));
    expect(screen.getByTestId("paginacao-resumo").textContent).toBe("Mostrando 21–21 de 21");
    expect(screen.getAllByRole("listitem")).toHaveLength(1);
  });
});

describe("marca v2 do rodapé", () => {
  const rodape = () => (
    <PaginacaoNumerada pagina={2} totalDePaginas={3} total={57} tamanho={20} onPagina={() => {}} />
  );

  it("desligado: nenhum data-rd-paginacao no DOM", () => {
    const { container } = render(rodape());
    expect(container.querySelector("[data-rd-paginacao]")).toBeNull();
  });

  it("ligado: rodapé, resumo, navegação e página atual marcados", () => {
    const { container } = render(<ProvedorDoRedesign ligado>{rodape()}</ProvedorDoRedesign>);
    const pecas = [...container.querySelectorAll("[data-rd-paginacao]")].map((e) =>
      e.getAttribute("data-rd-paginacao"),
    );
    expect(pecas).toEqual(expect.arrayContaining(["rodape", "resumo", "navegacao", "pagina-atual", "pagina"]));
    expect(screen.getByRole("button", { name: "Página 2" }).getAttribute("data-rd-paginacao")).toBe("pagina-atual");
  });
});
