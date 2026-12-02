/**
 * Fase 3 (Funil), visual v49 com o redesign LIGADO:
 *  1. a lista do "⋯" ao lado de "Editar cartão" (Compacta, Cor na coluna) não
 *     pode ser cortada pela linha de filtros, que rola de lado no computador;
 *  2. os interruptores dentro dela mostram quando estão ligados;
 *  3. "Levar selecionados para outro funil" nomeia o campo com rótulo visível,
 *     como os campos do v49 (o aria-label sozinho não aparece na tela).
 * Desligado, a janela fica como era.
 */
import fs from "node:fs";
import path from "node:path";

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { beforeAll, describe, expect, it, vi } from "vitest";

vi.mock("@/hooks/i18n/useT", () => ({ useT: () => (texto: string) => texto }));
vi.mock("@/hooks/kanban/useDestinosDeFunil", async (original) => ({
  ...(await original<Record<string, unknown>>()),
  useDestinosDeFunil: vi.fn(() => ({ data: [{ id: "p2", name: "Pós-venda" }] })),
}));

import { LevarLoteParaOutroFunilDialog } from "@/components/kanban/LevarLoteParaOutroFunilDialog";
import { ProvedorDoRedesign } from "@/lib/redesign/contexto";

beforeAll(() => {
  Element.prototype.hasPointerCapture ??= () => false;
  Element.prototype.scrollIntoView ??= () => {};
});

function montar(ligado: boolean, ui: ReactNode) {
  return render(
    <QueryClientProvider client={new QueryClient()}>
      <ProvedorDoRedesign ligado={ligado}>{ui}</ProvedorDoRedesign>
    </QueryClientProvider>,
  );
}

const css = fs.readFileSync(path.join(process.cwd(), "app/globals.css"), "utf8");
const semEspaco = css.replace(/\s+/g, " ");

describe("Mais ações do quadro (CSS do redesign)", () => {
  it("aberta, a linha de filtros deixa a lista sair (não corta)", () => {
    expect(semEspaco).toMatch(
      /\[data-redesign="ligado"\] \[data-rd-pipeline="filtros"\]:has\(\[data-rd-pipeline="mais-acoes"\]\[open\]\) \{[^}]*overflow: visible/,
    );
  });

  it("interruptor ligado dentro da lista tem estado visível", () => {
    expect(semEspaco).toMatch(
      /\[data-redesign="ligado"\] \[data-rd-pipeline="mais-acoes-lista"\] button\[aria-pressed="true"\] \{[^}]*color: var\(--color-accent\)/,
    );
  });
});

describe("Levar selecionados para outro funil", () => {
  it("ligado: o funil de destino tem rótulo visível ligado ao campo", () => {
    montar(
      true,
      <LevarLoteParaOutroFunilDialog
        open
        onOpenChange={() => {}}
        pipelineId="p1"
        leadIds={["a", "b"]}
      />,
    );
    const rotulo = screen.getByText("Funil de destino", { selector: "label" });
    const campo = document.getElementById(rotulo.getAttribute("for") ?? "");
    expect(campo?.getAttribute("role")).toBe("combobox");
  });

  it("desligado: sem rótulo novo", () => {
    montar(
      false,
      <LevarLoteParaOutroFunilDialog
        open
        onOpenChange={() => {}}
        pipelineId="p1"
        leadIds={["a", "b"]}
      />,
    );
    expect(screen.queryByText("Funil de destino", { selector: "label" })).toBeNull();
  });
});
