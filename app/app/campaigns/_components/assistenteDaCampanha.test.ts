import { describe, expect, it } from "vitest";

import { CAMPOS_INICIAIS, type CamposDaCampanha } from "./camposDaCampanha";
import {
  instanteDoAgendamento,
  previsaoDoEnvio,
  validarPasso,
  type ContextoDoAssistente,
} from "./assistenteDaCampanha";

/**
 * O assistente de "Nova campanha" (parte B, 04/12/2026): cinco passos sobre o
 * MESMO estado do formulário. Estas são as regras puras que ele expõe:
 *
 *  - `validarPasso(n)` devolve os erros POR CAMPO do passo n (vazio = pode seguir);
 *    o passo 5 (Revisar) soma todos;
 *  - `instanteDoAgendamento` converte data e hora digitadas, no fuso da
 *    organização, para o instante UTC que a ação `agendar` recebe;
 *  - `previsaoDoEnvio` estima quando a campanha começa e termina, respeitando a
 *    janela de envio (fora dela, a mensagem seguinte espera a abertura).
 */

const FUSO = "America/Sao_Paulo"; // GMT-3, sem horário de verão
// 04/12/2026, 09:00 em Brasília.
const AGORA = new Date("2026-12-04T12:00:00.000Z");

const ctx = (extra: Partial<ContextoDoAssistente> = {}): ContextoDoAssistente => ({
  ehOficial: false,
  modeloPronto: false,
  pessoas: 10,
  agora: AGORA,
  fuso: FUSO,
  ...extra,
});

const completos = (extra: Partial<CamposDaCampanha> = {}): CamposDaCampanha => ({
  ...CAMPOS_INICIAIS,
  tipoEscolhido: "nao_oficial",
  nome: "Convite de janeiro",
  canal: "sess-1",
  funilDoPublico: "funil-1",
  texto: "Olá {{primeiro_nome}}",
  ...extra,
});

describe("validarPasso", () => {
  it("campos completos: nenhum passo tem erro", () => {
    for (const n of [1, 2, 3, 4, 5] as const) expect(validarPasso(n, completos(), ctx())).toEqual({});
  });

  it("passo 1: sem tipo e sem número pede o tipo; nome e número são do passo 1", () => {
    const e = validarPasso(1, { ...CAMPOS_INICIAIS }, ctx());
    expect(e).toEqual({ tipo: "tipo", nome: "nome", canal: "canal" });
  });

  it("passo 1: tipo deduzido do número basta (sem tipoEscolhido, com canal)", () => {
    expect(validarPasso(1, completos({ tipoEscolhido: null }), ctx())).toEqual({});
  });

  it("passo 1 não olha o público nem a mensagem", () => {
    expect(validarPasso(1, completos({ funilDoPublico: "", texto: "" }), ctx())).toEqual({});
  });

  it("passo 2: sem critério de público", () => {
    expect(validarPasso(2, completos({ funilDoPublico: "" }), ctx())).toEqual({ publico: "criterio" });
  });

  it("passo 2: contatos escolhidos na campanha contam como critério", () => {
    const c = completos({ funilDoPublico: "", filtroSalvo: { incluir_contatos: ["c-1", "c-2"] } });
    expect(validarPasso(2, c, ctx())).toEqual({});
  });

  it("passo 2: público contado em zero bloqueia", () => {
    expect(validarPasso(2, completos(), ctx({ pessoas: 0 }))).toEqual({ publico: "publico_zero" });
  });

  it("passo 2: contagem ainda desconhecida (null) não bloqueia", () => {
    expect(validarPasso(2, completos(), ctx({ pessoas: null }))).toEqual({});
  });

  it("passo 2: a base legal mora aqui (interesse legítimo sem LIA)", () => {
    const c = completos({ baseLegal: "legitimate_interest", liaRef: "" });
    expect(validarPasso(2, c, ctx())).toEqual({ lia: "lia" });
    expect(validarPasso(1, c, ctx())).toEqual({});
  });

  it("passo 3: texto vazio no não oficial; modelo incompleto no oficial", () => {
    expect(validarPasso(3, completos({ texto: "  " }), ctx())).toEqual({ texto: "texto" });
    expect(validarPasso(3, completos({ texto: "" }), ctx({ ehOficial: true, modeloPronto: false }))).toEqual({
      modelo: "modelo",
    });
    expect(validarPasso(3, completos({ texto: "" }), ctx({ ehOficial: true, modeloPronto: true }))).toEqual({});
  });

  it("passo 4: intervalo inválido e janela com fim antes do início", () => {
    const c = completos({
      intervalo: { valores: { intervalo_segundos: 60, intervalo_variacao_segundos: 0 }, valido: false },
      janelaInicio: "20",
      janelaFim: "9",
    });
    expect(validarPasso(4, c, ctx())).toEqual({ intervalo: "intervalo", janela: "janela" });
  });

  it("passo 4: 'Agora' não pede data", () => {
    expect(validarPasso(4, completos({ quando: { modo: "agora", data: "", hora: "" } }), ctx())).toEqual({});
  });

  it("passo 4: agendado sem data e sem hora", () => {
    const c = completos({ quando: { modo: "agendado", data: "", hora: "" } });
    expect(validarPasso(4, c, ctx())).toEqual({ quando_data: "quando_data", quando_hora: "quando_hora" });
  });

  it("passo 4: data antes de hoje (no fuso da empresa)", () => {
    const c = completos({ quando: { modo: "agendado", data: "2026-12-03", hora: "10:00" } });
    expect(validarPasso(4, c, ctx())).toEqual({ quando_data: "quando_data" });
  });

  it("passo 4: hoje, mas a menos de 15 minutos de agora", () => {
    const c = completos({ quando: { modo: "agendado", data: "2026-12-04", hora: "09:10" } });
    expect(validarPasso(4, c, ctx())).toEqual({ quando_hora: "quando_hora" });
  });

  it("passo 4: hoje, a 15 minutos ou mais, passa", () => {
    const c = completos({ quando: { modo: "agendado", data: "2026-12-04", hora: "09:15" } });
    expect(validarPasso(4, c, ctx())).toEqual({});
  });

  it("passo 5 (Revisar) soma os erros de todos os passos", () => {
    const c = completos({ nome: "", funilDoPublico: "", texto: "" });
    expect(validarPasso(5, c, ctx())).toEqual({ nome: "nome", publico: "criterio", texto: "texto" });
  });
});

describe("instanteDoAgendamento", () => {
  it("converte data e hora de Brasília para o instante UTC", () => {
    expect(instanteDoAgendamento("2026-12-05", "09:00", FUSO)?.toISOString()).toBe("2026-12-05T12:00:00.000Z");
    expect(instanteDoAgendamento("2026-12-05", "22:30", FUSO)?.toISOString()).toBe("2026-12-06T01:30:00.000Z");
  });

  it("entrada incompleta ou inválida: null", () => {
    expect(instanteDoAgendamento("", "09:00", FUSO)).toBeNull();
    expect(instanteDoAgendamento("2026-12-05", "", FUSO)).toBeNull();
    expect(instanteDoAgendamento("2026-13-40", "09:00", FUSO)).toBeNull();
  });
});

describe("previsaoDoEnvio", () => {
  const janela = { inicio: 7, fim: 22 };

  it("ninguém para receber: sem previsão", () => {
    expect(previsaoDoEnvio({ pessoas: 0, intervalo: { min: 60, max: 60 }, inicio: AGORA, janela, fuso: FUSO })).toBeNull();
  });

  it("dentro da janela: a última sai (pessoas − 1) × intervalo médio depois do início", () => {
    const p = previsaoDoEnvio({ pessoas: 60, intervalo: { min: 30, max: 90 }, inicio: AGORA, janela, fuso: FUSO });
    expect(p?.comeca.toISOString()).toBe("2026-12-04T12:00:00.000Z");
    expect(p?.termina.toISOString()).toBe("2026-12-04T12:59:00.000Z");
  });

  it("a mensagem que cairia fora da janela espera a abertura do dia seguinte", () => {
    // 21:30 em Brasília; uma por hora: 21:30, (22:30 → 07:00), 08:00.
    const inicio = new Date("2026-12-05T00:30:00.000Z");
    const p = previsaoDoEnvio({ pessoas: 3, intervalo: { min: 3600, max: 3600 }, inicio, janela, fuso: FUSO });
    expect(p?.comeca.toISOString()).toBe("2026-12-05T00:30:00.000Z");
    expect(p?.termina.toISOString()).toBe("2026-12-05T11:00:00.000Z");
  });

  it("início fora da janela: começa na abertura seguinte", () => {
    // 23:00 em Brasília → começa às 07:00 do dia seguinte.
    const inicio = new Date("2026-12-05T02:00:00.000Z");
    const p = previsaoDoEnvio({ pessoas: 1, intervalo: { min: 60, max: 60 }, inicio, janela, fuso: FUSO });
    expect(p?.comeca.toISOString()).toBe("2026-12-05T10:00:00.000Z");
    expect(p?.termina.toISOString()).toBe("2026-12-05T10:00:00.000Z");
  });
});
