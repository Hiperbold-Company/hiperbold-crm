import { describe, expect, it, vi } from "vitest";

import { ErroDoProvedorDeVoz } from "./erro-do-provedor";
import { MODELO_DA_PREVIA_OPENAI, sintetizarVozOpenAi } from "./sintetizar-openai";

describe("sintetizarVozOpenAi", () => {
  it("pede à OpenAI a voz e o modelo de síntese, com a chave no cabeçalho", async () => {
    const fetchMock = vi.fn(async () => new Response(new Uint8Array([1, 2, 3]), { status: 200 }));
    const r = await sintetizarVozOpenAi({ apiKey: "sk-org", voz: "marin", texto: "Olá" }, fetchMock as unknown as typeof fetch);

    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://api.openai.com/v1/audio/speech");
    expect((init.headers as Record<string, string>).authorization).toBe("Bearer sk-org");
    expect(JSON.parse(String(init.body))).toEqual({
      model: MODELO_DA_PREVIA_OPENAI,
      voice: "marin",
      input: "Olá",
      response_format: "mp3",
    });
    expect(r.audio.length).toBe(3);
    expect(r.mimeType).toBe("audio/mpeg");
    expect(r.caracteres).toBe(3);
  });

  it("chave recusada: erro sem texto do provedor (que ecoaria parte da chave)", async () => {
    const corpo = JSON.stringify({ error: { message: "Incorrect API key provided: sk-abc***wxyz." } });
    const fetchMock = vi.fn(async () => new Response(corpo, { status: 401 }));
    const err = await sintetizarVozOpenAi({ apiKey: "sk-abcdwxyz", voz: "marin", texto: "Olá" }, fetchMock as unknown as typeof fetch).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ErroDoProvedorDeVoz);
    expect((err as ErroDoProvedorDeVoz).mensagemDoProvedor).toBeNull();
    expect(String((err as Error).message)).not.toContain("sk-");
  });

  it("outra recusa traz o motivo, sem nada que pareça chave", async () => {
    const corpo = JSON.stringify({ error: { message: "Invalid voice for key sk-proj-123" } });
    const fetchMock = vi.fn(async () => new Response(corpo, { status: 400 }));
    const err = (await sintetizarVozOpenAi({ apiKey: "k", voz: "marin", texto: "Olá" }, fetchMock as unknown as typeof fetch).catch((e: unknown) => e)) as ErroDoProvedorDeVoz;
    expect(err.status).toBe(400);
    expect(err.mensagemDoProvedor).toBe("Invalid voice for key [chave]");
  });
});
