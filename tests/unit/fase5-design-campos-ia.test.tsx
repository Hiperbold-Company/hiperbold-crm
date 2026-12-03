/**
 * FASE 5 — design de "A IA pode ler este campo" (redesign v49).
 *
 * No diálogo do campo personalizado, com o redesign ligado, cada interruptor
 * vira a LINHA de ajuste do v49 (`data-rd-campos="interruptor"`): título e
 * ajuda à esquerda, interruptor à direita. Em campo restrito ("visível só para
 * administradores") a linha da IA fica marcada como travada, com a explicação
 * ligada ao interruptor por `aria-describedby`.
 * Visual de antes: nenhuma marca nova.
 */
import { createElement, type ReactNode } from "react";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { IdiomaProvider } from "@/lib/i18n/IdiomaProvider";
import { ProvedorDoRedesign } from "@/lib/redesign/contexto";

vi.mock("@/hooks/auth/AuthProvider", () => ({ useMoedaDaOrgAtiva: () => "BRL" }));
vi.mock("sonner", () => ({ toast: { error: vi.fn(), success: vi.fn() } }));

const { DialogoDoCampo, rascunhoVazio } =
  await import("@/app/app/settings/campos-personalizados/_client");

afterEach(cleanup);

function comTudo(no: ReactNode, redesign: boolean) {
  return render(
    createElement(IdiomaProvider, {
      locale: "pt-BR",
      children: createElement(ProvedorDoRedesign, { ligado: redesign, children: no }),
    }),
  );
}

function dialogo(redesign: boolean, publico: boolean) {
  return comTudo(
    createElement(DialogoDoCampo, {
      inicial: {
        ...rascunhoVazio("contato"),
        label: "CPF",
        key: "cpf",
        publico,
        ia_pode_ler: true,
      },
      definicao: null,
      aoFechar: vi.fn(),
      aoSalvar: vi.fn(),
    }),
    redesign,
  );
}

const linhaDaIa = () =>
  document
    .getElementById("cp-ia-pode-ler")
    ?.closest('[data-rd-campos="interruptor"]') as HTMLElement | null;

describe("Campo personalizado — redesign ligado", () => {
  it("os interruptores viram linhas de ajuste, com o interruptor depois do texto", () => {
    dialogo(true, true);
    const linhas = document.querySelectorAll('[data-rd-campos="interruptor"]');
    expect(linhas.length).toBe(4);
    const linha = linhaDaIa()!;
    expect(linha).not.toBeNull();
    const sw = screen.getByRole("switch", { name: "A IA pode ler este campo" });
    const rotulo = linha.querySelector("label")!;
    expect(rotulo.compareDocumentPosition(sw) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(linha.hasAttribute("data-travado")).toBe(false);
    expect(sw.getAttribute("aria-checked")).toBe("true");
  });

  it("campo restrito: a linha da IA fica travada e explica o porquê", () => {
    dialogo(true, false);
    const linha = linhaDaIa()!;
    expect(linha.getAttribute("data-travado")).toBe("true");
    const sw = screen.getByRole("switch", {
      name: "A IA pode ler este campo",
    }) as HTMLButtonElement;
    expect(sw.disabled).toBe(true);
    expect(sw.getAttribute("aria-checked")).toBe("false");
    const ajuda = document.getElementById(sw.getAttribute("aria-describedby")!)!;
    expect(ajuda.textContent).toContain("Campo visível só para administradores nunca chega à IA.");
    expect(linha.contains(ajuda)).toBe(true);
  });
});

describe("Campo personalizado — visual de antes", () => {
  it("nenhuma linha nova", () => {
    dialogo(false, false);
    expect(document.querySelectorAll('[data-rd-campos="interruptor"]').length).toBe(0);
    const sw = screen.getByRole("switch", {
      name: "A IA pode ler este campo",
    }) as HTMLButtonElement;
    expect(sw.disabled).toBe(true);
  });
});
