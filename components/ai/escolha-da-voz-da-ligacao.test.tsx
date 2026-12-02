import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/hooks/i18n/useT", () => ({ useT: () => (chave: string) => chave }));

import { SeletorDaVozDaLigacao, SeletorDoModeloDeVoz } from "./EscolhaDaVozDaLigacao";

function resposta(corpo: unknown, status = 200) {
  return new Response(JSON.stringify(corpo), { status, headers: { "content-type": "application/json" } });
}

beforeAll(() => {
  // O jsdom não tem as APIs que o Radix Select e o <audio> usam.
  Element.prototype.scrollIntoView = vi.fn();
  Element.prototype.hasPointerCapture = vi.fn(() => false);
  Element.prototype.releasePointerCapture = vi.fn();
  HTMLMediaElement.prototype.play = vi.fn(async () => undefined);
  HTMLMediaElement.prototype.pause = vi.fn();
});

let fetchMock: ReturnType<typeof vi.fn>;
beforeEach(() => {
  fetchMock = vi.fn(async () => resposta({ data: { audioBase64: "AA==", mimeType: "audio/mpeg" } }));
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function abrirEEscolher(nomeDoCampo: string, opcao: string) {
  const gatilho = screen.getByRole("combobox", { name: nomeDoCampo });
  fireEvent.keyDown(gatilho, { key: "Enter" });
  fireEvent.click(screen.getByRole("option", { name: opcao }));
}

describe("aba Voz — nomes amigáveis", () => {
  it("o modelo mostra o nome simples e grava o código", () => {
    const onChange = vi.fn();
    render(<SeletorDoModeloDeVoz value="gpt-realtime" onChange={onChange} />);
    const gatilho = screen.getByRole("combobox", { name: "Modelo de voz" });
    expect(gatilho).toHaveTextContent("GPT Realtime");
    expect(gatilho).not.toHaveTextContent("gpt-realtime");

    abrirEEscolher("Modelo de voz", "GPT Realtime 2.1 Mini");
    expect(onChange).toHaveBeenCalledWith("gpt-realtime-2.1-mini");
  });

  it("a voz mostra o nome próprio e grava o código", () => {
    const onChange = vi.fn();
    render(<SeletorDaVozDaLigacao value="marin" onChange={onChange} />);
    expect(screen.getByRole("combobox", { name: "Voz" })).toHaveTextContent("Marin");

    abrirEEscolher("Voz", "Cedar");
    expect(onChange).toHaveBeenCalledWith("cedar");
  });
});

describe("aba Voz — ouvir a voz escolhida", () => {
  it("chama a prévia com a voz escolhida e toca o áudio", async () => {
    render(<SeletorDaVozDaLigacao value="cedar" onChange={vi.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: "Ouvir a voz escolhida" }));

    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("/api/v1/ai/voz/preview-realtime");
    expect(init.method).toBe("POST");
    expect(JSON.parse(String(init.body))).toEqual({ voice: "cedar" });
    expect(await screen.findByRole("button", { name: "Parar a prévia da voz" })).toBeTruthy();
    expect((screen.getByTestId("voz-ligacao-audio") as HTMLAudioElement).src).toContain("data:audio/mpeg;base64,AA==");
  });

  it("durante a geração: aria-busy, rótulo de geração e largura fixa; depois volta ao normal", async () => {
    let liberar!: (r: Response) => void;
    fetchMock.mockImplementation(() => new Promise<Response>((res) => (liberar = res)));
    render(<SeletorDaVozDaLigacao value="cedar" onChange={vi.fn()} />);
    const antes = screen.getByRole("button", { name: "Ouvir a voz escolhida" });
    expect(antes.getAttribute("aria-busy")).toBe("false");
    expect(antes.className).toContain("min-w-28");
    fireEvent.click(antes);

    const gerando = await screen.findByRole("button", { name: "Gerando a prévia da voz" });
    expect(gerando.getAttribute("aria-busy")).toBe("true");
    expect(gerando.className).toContain("min-w-28");

    liberar(resposta({ data: { audioBase64: "AA==", mimeType: "audio/mpeg" } }));
    expect(await screen.findByRole("button", { name: "Parar a prévia da voz" })).toBeTruthy();
  });

  it("erro da prévia: alerta com ícone decorativo", async () => {
    fetchMock.mockResolvedValue(resposta({ error: { code: "x", message: "x", request_id: "r" } }, 500));
    render(<SeletorDaVozDaLigacao value="cedar" onChange={vi.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: "Ouvir a voz escolhida" }));
    const alerta = await screen.findByRole("alert", {}, { timeout: 5000 });
    expect(alerta.querySelector("svg")?.getAttribute("aria-hidden")).toBe("true");
  });

  it("limite de prévias: mostra a mensagem da rota", async () => {
    fetchMock.mockResolvedValue(
      resposta(
        {
          error: {
            code: "rate_limited",
            message: "Muitas prévias em sequência. Espere um minuto e tente de novo.",
            request_id: "r1",
          },
        },
        429,
      ),
    );
    render(<SeletorDaVozDaLigacao value="marin" onChange={vi.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: "Ouvir a voz escolhida" }));

    // Sem Retry-After o apiClient repete o 429 com backoff curto antes de desistir.
    expect(await screen.findByRole("alert", {}, { timeout: 5000 })).toHaveTextContent(
      "Muitas prévias em sequência. Espere um minuto e tente de novo.",
    );
    expect(screen.getByRole("button", { name: "Ouvir a voz escolhida" })).not.toBeDisabled();
  });

  it("sem voz escolhida: o botão fica desabilitado e nada é pedido", () => {
    render(<SeletorDaVozDaLigacao value="" onChange={vi.fn()} />);
    const botao = screen.getByRole("button", { name: "Ouvir a voz escolhida" });
    expect(botao).toBeDisabled();
    fireEvent.click(botao);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
