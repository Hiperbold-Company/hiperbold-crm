import { describe, expect, it } from "vitest";

import { PURPOSE_VOZ } from "@/lib/ai/voz/limites-da-voz";

import { PURPOSE_DA_VOZ, TARIFAS_REALTIME, custoDaSessao, linhaDaLigacao, somarUsoDaResposta, usoVazio } from "./uso-da-sessao";

/** Formato de `response.done.response.usage` da OpenAI Realtime. */
const USO_DE_UMA_RESPOSTA = {
  total_tokens: 330,
  input_tokens: 250,
  output_tokens: 80,
  input_token_details: {
    text_tokens: 50,
    audio_tokens: 200,
    cached_tokens: 40,
    cached_tokens_details: { text_tokens: 10, audio_tokens: 30 },
  },
  output_token_details: { text_tokens: 20, audio_tokens: 60 },
};

describe("uso da sessão de voz", () => {
  it("soma o uso de cada response.done", () => {
    const uso = somarUsoDaResposta(somarUsoDaResposta(usoVazio(), USO_DE_UMA_RESPOSTA), USO_DE_UMA_RESPOSTA);
    expect(uso).toEqual({
      respostas: 2,
      entrada: 500,
      saida: 160,
      entradaAudio: 400,
      entradaTexto: 100,
      entradaCache: 80,
      entradaCacheAudio: 60,
      entradaCacheTexto: 20,
      saidaAudio: 120,
      saidaTexto: 40,
    });
  });

  it("response.done sem usage (resposta cancelada) não conta", () => {
    expect(somarUsoDaResposta(usoVazio(), undefined)).toEqual(usoVazio());
    expect(somarUsoDaResposta(usoVazio(), null)).toEqual(usoVazio());
  });

  it("campo fora do formato vira 0, nunca NaN", () => {
    const uso = somarUsoDaResposta(usoVazio(), { input_tokens: "muitos", output_tokens: -3 });
    expect(uso.entrada).toBe(0);
    expect(uso.saida).toBe(0);
    expect(uso.respostas).toBe(1);
  });

  it("a linha da ligação leva tokens medidos, duração e o custo pela tarifa oficial de realtime", () => {
    const uso = somarUsoDaResposta(usoVazio(), USO_DE_UMA_RESPOSTA);
    expect(
      linhaDaLigacao({
        organizationId: "org1",
        agentId: "ag1",
        contactId: null,
        modelo: "gpt-realtime",
        uso,
        duracaoMs: 42_000,
        erro: null,
      }),
    ).toEqual({
      organization_id: "org1",
      agent_id: "ag1",
      contact_id: null,
      purpose: PURPOSE_DA_VOZ,
      provider: "openai",
      model: "gpt-realtime",
      input_tokens: 250,
      output_tokens: 80,
      // gpt-realtime: áudio 32 / 0,40 / 64, texto 4 / 0,40 / 16 USD por milhão.
      // (170×32 + 30×0,4 + 40×4 + 10×0,4 + 60×64 + 20×16) / 1e6 USD = 0,009776 USD = 0,9776 centavo.
      cost_cents: expect.closeTo(0.9776, 9),
      latency_ms: 42_000,
      erro: null,
    });
  });

  it("modelo realtime fora da tabela: custo real nulo e estimado pela tarifa mais cara", () => {
    const uso = somarUsoDaResposta(usoVazio(), USO_DE_UMA_RESPOSTA);
    const linha = linhaDaLigacao({
      organizationId: "org1",
      agentId: null,
      contactId: null,
      modelo: "gpt-realtime-9",
      uso,
      duracaoMs: 1_000,
      erro: null,
    });
    expect(linha.cost_cents).toBeNull();
    // Mais cara: áudio 32 / 0,40 / 64, texto 4 / 0,40 / 24 (a saída de texto do 2.1).
    // (170×32 + 30×0,4 + 40×4 + 10×0,4 + 60×64 + 20×24) / 1e6 USD = 0,009936 USD.
    expect(linha.custo_estimado_cents).toBeCloseTo(0.9936, 9);
  });

  it("modelo conhecido não leva estimado; o mini custa menos que o grande; snapshot com data casa", () => {
    const uso = somarUsoDaResposta(usoVazio(), USO_DE_UMA_RESPOSTA);
    expect(custoDaSessao("gpt-realtime", uso).estimado).toBeNull();
    expect(custoDaSessao("gpt-realtime-mini", uso).real!).toBeLessThan(custoDaSessao("gpt-realtime", uso).real!);
    expect(custoDaSessao("gpt-realtime-2025-08-28", uso).real).toBeCloseTo(custoDaSessao("gpt-realtime", uso).real!, 12);
    expect(Object.keys(TARIFAS_REALTIME)).toEqual(
      expect.arrayContaining(["gpt-realtime", "gpt-realtime-mini", "gpt-realtime-2.1", "gpt-realtime-2.1-mini"]),
    );
  });

  it("sem o detalhe do cache, a entrada inteira vai pelo preço cheio", () => {
    const uso = somarUsoDaResposta(usoVazio(), {
      input_tokens: 1_000_000,
      output_tokens: 0,
      input_token_details: { audio_tokens: 1_000_000, text_tokens: 0, cached_tokens: 900_000 },
    });
    expect(custoDaSessao("gpt-realtime", uso).real).toBeCloseTo(3200, 9);
  });

  it("handshake recusado vira linha de erro", () => {
    const linha = linhaDaLigacao({
      organizationId: "org1",
      agentId: "ag1",
      contactId: "c1",
      modelo: "gpt-realtime",
      uso: usoVazio(),
      duracaoMs: 300,
      erro: { message: "handshake rejeitado: invalid_api_key", status: 401 },
    });
    expect(linha.erro).toEqual({ message: "handshake rejeitado: invalid_api_key", status: 401 });
    expect(linha.input_tokens).toBe(0);
  });

  it("Hiperbold: uma linha só por ligação, no ponto que a carteira e o orçamento da voz leem, com a origem da chave", () => {
    // A carteira e o orçamento da voz consultam `llm_calls` por `PURPOSE_VOZ`
    // (D-117): a linha da ligação tem de cair nesse mesmo ponto.
    expect(PURPOSE_DA_VOZ).toBe(PURPOSE_VOZ);
    const linha = linhaDaLigacao({
      organizationId: "org1",
      agentId: "ag1",
      contactId: null,
      modelo: "gpt-realtime",
      uso: usoVazio(),
      duracaoMs: 1_000,
      erro: null,
      origemDaChave: "chave_da_instalacao",
    });
    expect(linha.origem_da_chave).toBe("chave_da_instalacao");
  });
});
