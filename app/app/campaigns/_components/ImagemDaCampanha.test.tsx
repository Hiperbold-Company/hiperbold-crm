/**
 * A imagem da campanha travada (passo fechado ou gravando) não aceita arquivo
 * solto: o fieldset desabilita os botões, mas não o arrastar-e-soltar.
 */
import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { ImagemDaCampanha } from "./ImagemDaCampanha";

vi.mock("@/hooks/i18n/useT", () => ({ useT: () => (chave: string) => chave }));
vi.mock("@/lib/redesign/campanha", () => ({ useMarcaDaCampanha: () => () => undefined }));

function soltar(caixa: Element) {
  const arquivo = new File(["x"], "foto.png", { type: "image/png" });
  fireEvent.drop(caixa, { dataTransfer: { files: [arquivo] } });
}

function caixaVazia() {
  return screen.getByText("Arraste uma imagem ou escolha um arquivo").parentElement as HTMLElement;
}

describe("ImagemDaCampanha: soltar arquivo", () => {
  it("destravada: o arquivo solto chega a quem criou", () => {
    const onArquivoLocal = vi.fn();
    render(<ImagemDaCampanha campanhaId={null} valor={null} editavel onChange={vi.fn()} onArquivoLocal={onArquivoLocal} />);
    soltar(caixaVazia());
    expect(onArquivoLocal).toHaveBeenCalledTimes(1);
  });

  it("travada: soltar arquivo não escolhe nada", () => {
    const onArquivoLocal = vi.fn();
    render(<ImagemDaCampanha campanhaId={null} valor={null} editavel disabled onChange={vi.fn()} onArquivoLocal={onArquivoLocal} />);
    soltar(caixaVazia());
    expect(onArquivoLocal).not.toHaveBeenCalled();
  });
});
