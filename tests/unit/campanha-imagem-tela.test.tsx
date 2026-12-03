/**
 * Campanha com imagem — os três componentes da tela (plano da tela do design, 03/12, com o
 * intervalo em MINUTOS por decisão do Filipe).
 *
 * - TipoDaCampanha: "Por onde enviar", dois cartões num radiogroup (API Oficial / API não oficial);
 *   tipo sem número conectado fica desabilitado; fora do rascunho o outro cartão fica travado.
 * - ImagemDaCampanha: uma caixa com quatro estados (vazio, carregando, erro, prévia) em estado
 *   React; erro do upload chega como código (tipo | tamanho | rede) e vira o texto certo.
 * - IntervaloDaCampanha: "de X a Y minutos", mínimo 1 minuto, Y >= X; devolve SEGUNDOS
 *   (intervalo_segundos = X*60, intervalo_variacao_segundos = (Y-X)*60).
 */
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ImagemDaCampanha } from "@/app/app/campaigns/_components/ImagemDaCampanha";
import { IntervaloDaCampanha } from "@/app/app/campaigns/_components/IntervaloDaCampanha";
import { TipoDaCampanha } from "@/app/app/campaigns/_components/TipoDaCampanha";

const CAMPANHA = "33333333-3333-4333-8333-333333333333";

describe("TipoDaCampanha", () => {
  it("⭐ dois cartões num radiogroup, com o escolhido marcado", () => {
    render(<TipoDaCampanha valor="nao_oficial" contagem={{ oficial: 2, naoOficial: 1 }} onChange={() => {}} />);
    expect(screen.getByRole("radiogroup")).toBeInTheDocument();
    const radios = screen.getAllByRole("radio");
    expect(radios).toHaveLength(2);
    expect(screen.getByRole("radio", { name: /API não oficial/i })).toHaveAttribute("aria-checked", "true");
    expect(screen.getByRole("radio", { name: /API Oficial/i })).toHaveAttribute("aria-checked", "false");
  });

  it("⭐ clicar no outro cartão chama onChange com o tipo", () => {
    const onChange = vi.fn();
    render(<TipoDaCampanha valor="nao_oficial" contagem={{ oficial: 2, naoOficial: 1 }} onChange={onChange} />);
    fireEvent.click(screen.getByRole("radio", { name: /API Oficial/i }));
    expect(onChange).toHaveBeenCalledWith("oficial");
  });

  it("⭐ tipo sem número conectado: cartão desabilitado e com o aviso", () => {
    const onChange = vi.fn();
    render(<TipoDaCampanha valor="nao_oficial" contagem={{ oficial: 0, naoOficial: 1 }} onChange={onChange} />);
    const oficial = screen.getByRole("radio", { name: /API Oficial/i });
    expect(oficial).toHaveAttribute("aria-disabled", "true");
    expect(screen.getByText(/Nenhum número conectado/i)).toBeInTheDocument();
    fireEvent.click(oficial);
    expect(onChange).not.toHaveBeenCalled();
  });

  it("⭐ travado (fora do rascunho): o outro cartão não troca e a dica aparece", () => {
    const onChange = vi.fn();
    render(
      <TipoDaCampanha valor="oficial" contagem={{ oficial: 1, naoOficial: 1 }} travado onChange={onChange} />,
    );
    const outro = screen.getByRole("radio", { name: /API não oficial/i });
    expect(outro).toHaveAttribute("aria-disabled", "true");
    fireEvent.click(outro);
    expect(onChange).not.toHaveBeenCalled();
    expect(screen.getByText(/O tipo não muda depois que a campanha sai do rascunho/i)).toBeInTheDocument();
  });
});

describe("ImagemDaCampanha", () => {
  const fetchMock = vi.fn();
  beforeEach(() => {
    fetchMock.mockReset();
    vi.stubGlobal("fetch", fetchMock);
    vi.stubGlobal("URL", Object.assign(URL, { createObjectURL: () => "blob:previa", revokeObjectURL: () => {} }));
  });
  afterEach(() => vi.unstubAllGlobals());

  const jpg = (tamanho = 1024) => new File([new Uint8Array(tamanho)], "foto.jpg", { type: "image/jpeg" });
  const entrada = () => screen.getByLabelText(/Escolher imagem/i, { selector: "input" }) as HTMLInputElement;

  it("⭐ vazio: mostra a ajuda e o botão de escolher", () => {
    render(<ImagemDaCampanha campanhaId={CAMPANHA} valor={null} editavel onChange={() => {}} />);
    expect(screen.getByText(/JPG ou PNG, até 5 MB/i)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Escolher imagem/i })).toBeInTheDocument();
  });

  it("⭐ upload certo: chama a rota da campanha e devolve os dados pelo onChange (prévia)", async () => {
    fetchMock.mockResolvedValue(
      new Response(
        JSON.stringify({
          data: {
            storage_path: `org/campanhas/${CAMPANHA}/x.jpg`,
            mime: "image/jpeg",
            filename: "foto.jpg",
            size_bytes: 1024,
          },
        }),
        { status: 201 },
      ),
    );
    const onChange = vi.fn();
    render(<ImagemDaCampanha campanhaId={CAMPANHA} valor={null} editavel onChange={onChange} />);
    await act(async () => {
      fireEvent.change(entrada(), { target: { files: [jpg()] } });
    });
    await waitFor(() => expect(onChange).toHaveBeenCalled());
    expect(String(fetchMock.mock.calls[0]![0])).toBe(`/api/v1/campaigns/${CAMPANHA}/media`);
    expect(onChange.mock.calls.at(-1)![0]).toMatchObject({
      storage_path: `org/campanhas/${CAMPANHA}/x.jpg`,
      mime: "image/jpeg",
      filename: "foto.jpg",
      size_bytes: 1024,
    });
  });

  it("⭐ arquivo que não é JPG/PNG: erro de tipo sem chamar a rota", async () => {
    render(<ImagemDaCampanha campanhaId={CAMPANHA} valor={null} editavel onChange={() => {}} />);
    await act(async () => {
      fireEvent.change(entrada(), { target: { files: [new File(["x"], "a.gif", { type: "image/gif" })] } });
    });
    expect(await screen.findByRole("alert")).toHaveTextContent(/Use JPG ou PNG/i);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("⭐ acima de 5 MB: erro de tamanho sem chamar a rota", async () => {
    render(<ImagemDaCampanha campanhaId={CAMPANHA} valor={null} editavel onChange={() => {}} />);
    await act(async () => {
      fireEvent.change(entrada(), { target: { files: [jpg(5 * 1024 * 1024 + 1)] } });
    });
    expect(await screen.findByRole("alert")).toHaveTextContent(/passou de 5 MB/i);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("⭐ o servidor recusa o tipo (415): mostra o erro de tipo", async () => {
    fetchMock.mockResolvedValue(
      new Response(JSON.stringify({ error: { code: "unsupported_media_type", message: "x", details: { motivo: "tipo" } } }), {
        status: 415,
      }),
    );
    render(<ImagemDaCampanha campanhaId={CAMPANHA} valor={null} editavel onChange={() => {}} />);
    await act(async () => {
      fireEvent.change(entrada(), { target: { files: [jpg()] } });
    });
    expect(await screen.findByRole("alert")).toHaveTextContent(/Use JPG ou PNG/i);
  });

  it("⭐ falha de rede: erro genérico com tentar de novo", async () => {
    fetchMock.mockRejectedValue(new TypeError("Failed to fetch"));
    render(<ImagemDaCampanha campanhaId={CAMPANHA} valor={null} editavel onChange={() => {}} />);
    await act(async () => {
      fireEvent.change(entrada(), { target: { files: [jpg()] } });
    });
    expect(await screen.findByRole("alert")).toHaveTextContent(/Não foi possível enviar a imagem/i);
  });

  it("⭐ prévia: Remover chama onChange(null); sem editar, não há botões", () => {
    const valor = { storage_path: `org/campanhas/${CAMPANHA}/x.jpg`, mime: "image/jpeg", filename: "foto.jpg", size_bytes: 1024 };
    const onChange = vi.fn();
    const { rerender } = render(
      <ImagemDaCampanha campanhaId={CAMPANHA} valor={valor} editavel onChange={onChange} />,
    );
    expect(screen.getByText("foto.jpg")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /Remover imagem/i }));
    expect(onChange).toHaveBeenCalledWith(null);

    rerender(<ImagemDaCampanha campanhaId={CAMPANHA} valor={valor} editavel={false} onChange={onChange} />);
    expect(screen.queryByRole("button", { name: /Remover imagem/i })).toBeNull();
    expect(screen.queryByRole("button", { name: /Trocar/i })).toBeNull();
  });
});

describe("IntervaloDaCampanha", () => {
  const campos = () => screen.getAllByRole("spinbutton") as HTMLInputElement[];

  it("⭐ mostra em minutos o que vem em segundos", () => {
    render(<IntervaloDaCampanha intervaloSegundos={120} variacaoSegundos={180} onChange={() => {}} />);
    const [de, ate] = campos();
    expect(de!.value).toBe("2");
    expect(ate!.value).toBe("5");
    expect(screen.getByText(/minutos/i)).toBeInTheDocument();
  });

  it("⭐ devolve segundos: de 1 a 4 minutos = 60 + variação 180", () => {
    const onChange = vi.fn();
    render(<IntervaloDaCampanha intervaloSegundos={60} variacaoSegundos={0} onChange={onChange} />);
    fireEvent.change(campos()[1]!, { target: { value: "4" } });
    expect(onChange).toHaveBeenLastCalledWith({ intervalo_segundos: 60, intervalo_variacao_segundos: 180 }, true);
  });

  it("⭐ abaixo de 1 minuto: erro e inválido", () => {
    const onChange = vi.fn();
    render(<IntervaloDaCampanha intervaloSegundos={60} variacaoSegundos={0} onChange={onChange} />);
    fireEvent.change(campos()[0]!, { target: { value: "0" } });
    expect(screen.getByRole("alert")).toHaveTextContent(/mínimo é 1 minuto/i);
    expect(onChange.mock.calls.at(-1)![1]).toBe(false);
  });

  it("⭐ segundo número menor que o primeiro: erro e inválido", () => {
    const onChange = vi.fn();
    render(<IntervaloDaCampanha intervaloSegundos={300} variacaoSegundos={0} onChange={onChange} />);
    fireEvent.change(campos()[1]!, { target: { value: "2" } });
    expect(screen.getByRole("alert")).toHaveTextContent(/maior ou igual ao primeiro/i);
    expect(onChange.mock.calls.at(-1)![1]).toBe(false);
  });

  it("X = Y vale (intervalo fixo, variação 0)", () => {
    const onChange = vi.fn();
    render(<IntervaloDaCampanha intervaloSegundos={120} variacaoSegundos={60} onChange={onChange} />);
    fireEvent.change(campos()[1]!, { target: { value: "2" } });
    expect(onChange).toHaveBeenLastCalledWith({ intervalo_segundos: 120, intervalo_variacao_segundos: 0 }, true);
  });
});
