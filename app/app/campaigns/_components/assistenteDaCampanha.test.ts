import { describe, expect, it } from "vitest";

import { comEscolhidos, entrarNaLista, temRecorteNoFiltro } from "./assistente/publicoDoAssistente";
import { CAMPOS_INICIAIS, filtroDosCampos, type CamposDaCampanha } from "./camposDaCampanha";
import {
  corpoDoRitmo,
  dataCurtaNoFuso,
  dataNoFuso,
  errosDoAgendamento,
  FUSO_PADRAO,
  fusoValido,
  instanteDoAgendamento,
  menorTeto,
  previsaoDoEnvio,
  validarPasso,
  validarRascunho,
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

describe("previsaoDoEnvio: tetos e guardas", () => {
  const janela = { inicio: 7, fim: 22 };
  const umPorMinuto = { min: 60, max: 60 };

  it("teto diário empurra o fim para dias depois (cada dia recomeça na abertura)", () => {
    // 09:00 em Brasília, 2 por dia: 04/12 09:00 e 09:01; 05/12 07:00 e 07:01; 06/12 07:00.
    const p = previsaoDoEnvio({ pessoas: 5, intervalo: umPorMinuto, inicio: AGORA, janela, fuso: FUSO, tetoDiario: 2 });
    expect(p?.comeca.toISOString()).toBe("2026-12-04T12:00:00.000Z");
    expect(p?.termina.toISOString()).toBe("2026-12-06T10:00:00.000Z");
  });

  it("teto por hora: a seguinte espera a próxima hora cheia", () => {
    // 2 por hora: 09:00, 09:01 | 10:00, 10:01 | 11:00.
    const p = previsaoDoEnvio({ pessoas: 5, intervalo: umPorMinuto, inicio: AGORA, janela, fuso: FUSO, tetoHorario: 2 });
    expect(p?.termina.toISOString()).toBe("2026-12-04T14:00:00.000Z");
  });

  it("o menor teto vale (campanha, limite diário do número, aquecimento de hoje)", () => {
    expect(menorTeto(null, 50, 3)).toBe(3);
    expect(menorTeto(undefined, null)).toBeNull();
    expect(menorTeto(0, -1, Number.NaN)).toBeNull();
    const comTeto = previsaoDoEnvio({
      pessoas: 5,
      intervalo: umPorMinuto,
      inicio: AGORA,
      janela,
      fuso: FUSO,
      tetoDiario: menorTeto(null, 100, 2),
    });
    expect(comTeto?.termina.toISOString()).toBe("2026-12-06T10:00:00.000Z");
  });

  it("pessoas que não é inteiro ≥ 1, ou intervalo que não é número: sem previsão", () => {
    const base = { intervalo: umPorMinuto, inicio: AGORA, janela, fuso: FUSO };
    expect(previsaoDoEnvio({ ...base, pessoas: Number.NaN })).toBeNull();
    expect(previsaoDoEnvio({ ...base, pessoas: 2.5 })).toBeNull();
    expect(previsaoDoEnvio({ ...base, pessoas: -3 })).toBeNull();
    expect(previsaoDoEnvio({ ...base, pessoas: 3, intervalo: { min: Number.NaN, max: 60 } })).toBeNull();
    expect(previsaoDoEnvio({ ...base, pessoas: 3, intervalo: { min: Infinity, max: 60 } })).toBeNull();
  });

  it("passo 0: todas no mesmo instante; com teto por hora, de hora em hora", () => {
    const zero = { min: 0, max: 0 };
    const p = previsaoDoEnvio({ pessoas: 10, intervalo: zero, inicio: AGORA, janela, fuso: FUSO });
    expect(p?.termina.toISOString()).toBe(AGORA.toISOString());
    const comTeto = previsaoDoEnvio({ pessoas: 10, intervalo: zero, inicio: AGORA, janela, fuso: FUSO, tetoHorario: 4 });
    expect(comTeto?.termina.toISOString()).toBe("2026-12-04T14:00:00.000Z"); // 4 às 09h, 4 às 10h, 2 às 11h
  });

  it("janela até 24: fecha à meia-noite e reabre às 7h", () => {
    // 23:30 de 04/12 em Brasília, uma a cada 30 min: 23:30 | 05/12 07:00, 07:30.
    const inicio = new Date("2026-12-05T02:30:00.000Z");
    const p = previsaoDoEnvio({ pessoas: 3, intervalo: { min: 1800, max: 1800 }, inicio, janela: { inicio: 7, fim: 24 }, fuso: FUSO });
    expect(p?.comeca.toISOString()).toBe("2026-12-05T02:30:00.000Z");
    expect(p?.termina.toISOString()).toBe("2026-12-05T10:30:00.000Z");
  });

  it("vários dias: 15 por dia (uma por hora, das 7h às 22h)", () => {
    const inicio = new Date("2026-12-04T10:00:00.000Z"); // 07:00 em Brasília
    const p = previsaoDoEnvio({ pessoas: 40, intervalo: { min: 3600, max: 3600 }, inicio, janela, fuso: FUSO });
    // 15 em 04/12, 15 em 05/12, 10 em 06/12 (07h…16h).
    expect(p?.termina.toISOString()).toBe("2026-12-06T19:00:00.000Z");
  });

  it("fuso inválido conta no padrão do produto", () => {
    const certo = previsaoDoEnvio({ pessoas: 3, intervalo: { min: 3600, max: 3600 }, inicio: AGORA, janela, fuso: FUSO });
    const invalido = previsaoDoEnvio({ pessoas: 3, intervalo: { min: 3600, max: 3600 }, inicio: AGORA, janela, fuso: "Marte/Base" });
    expect(invalido).toEqual(certo);
  });
});

describe("datas no fuso", () => {
  it("fuso vazio, ausente ou desconhecido vira America/Sao_Paulo", () => {
    expect(FUSO_PADRAO).toBe("America/Sao_Paulo");
    expect(fusoValido("")).toBe(FUSO_PADRAO);
    expect(fusoValido(null)).toBe(FUSO_PADRAO);
    expect(fusoValido("Marte/Base")).toBe(FUSO_PADRAO);
    expect(fusoValido("America/New_York")).toBe("America/New_York");
    expect(instanteDoAgendamento("2026-12-05", "09:00", "Marte/Base")?.toISOString()).toBe("2026-12-05T12:00:00.000Z");
  });

  it("virada de dia: às 22h30 em Brasília o UTC já é amanhã, e hoje ainda é hoje", () => {
    const agora = new Date("2026-12-05T01:30:00.000Z"); // 04/12 22:30 em Brasília
    expect(dataNoFuso(agora, FUSO)).toBe("2026-12-04");
    expect(errosDoAgendamento("2026-12-04", "22:45", agora, FUSO)).toEqual({});
    expect(errosDoAgendamento("2026-12-04", "22:40", agora, FUSO)).toEqual({ quando_hora: "quando_hora" });
    expect(errosDoAgendamento("2026-12-03", "23:00", agora, FUSO)).toEqual({ quando_data: "quando_data" });
  });

  it("America/New_York com horário de verão: o mesmo 09:00 muda de UTC", () => {
    const ny = "America/New_York";
    expect(instanteDoAgendamento("2027-03-13", "09:00", ny)?.toISOString()).toBe("2027-03-13T14:00:00.000Z"); // EST
    expect(instanteDoAgendamento("2027-03-14", "09:00", ny)?.toISOString()).toBe("2027-03-14T13:00:00.000Z"); // EDT
    expect(instanteDoAgendamento("2026-11-01", "09:00", ny)?.toISOString()).toBe("2026-11-01T14:00:00.000Z"); // EST de novo
  });

  it("00:00 e 23:59 são horários válidos; 24:00 não", () => {
    expect(instanteDoAgendamento("2026-12-05", "00:00", FUSO)?.toISOString()).toBe("2026-12-05T03:00:00.000Z");
    expect(instanteDoAgendamento("2026-12-05", "23:59", FUSO)?.toISOString()).toBe("2026-12-06T02:59:00.000Z");
    expect(instanteDoAgendamento("2026-12-05", "24:00", FUSO)).toBeNull();
  });

  it("data curta pelo Intl do idioma, com o ano só quando não é o ano corrente", () => {
    expect(dataCurtaNoFuso(new Date("2026-12-15T13:00:00.000Z"), FUSO, "pt-BR", AGORA)).toBe("15/12");
    expect(dataCurtaNoFuso(new Date("2027-01-15T13:00:00.000Z"), FUSO, "pt-BR", AGORA)).toBe("15/01/2027");
    expect(dataCurtaNoFuso(new Date("2026-12-15T13:00:00.000Z"), FUSO, "en-US", AGORA)).toBe("12/15");
    // 31/12 às 23:30 em Brasília já é 2027 em UTC — o ano é o do fuso.
    expect(dataCurtaNoFuso(new Date("2027-01-01T02:30:00.000Z"), FUSO, "pt-BR", AGORA)).toBe("31/12");
  });
});

describe("validarRascunho (Salvar rascunho)", () => {
  it("não pede data, horário, texto nem público maior que zero", () => {
    const c = completos({ texto: "", quando: { modo: "agendado", data: "", hora: "" } });
    expect(validarRascunho(c, ctx({ pessoas: 0 }))).toEqual({});
  });

  it("pede o mínimo do POST: nome, número, critério, LIA e ritmo válido", () => {
    const c = completos({
      nome: " ",
      canal: "",
      funilDoPublico: "",
      baseLegal: "legitimate_interest",
      janelaInicio: "20",
      janelaFim: "8",
    });
    expect(validarRascunho(c, ctx())).toEqual({
      nome: "nome",
      canal: "canal",
      publico: "criterio",
      lia: "lia",
      janela: "janela",
    });
  });
});

describe("corpoDoRitmo (PATCH depois de preparada)", () => {
  it("não oficial: intervalo, janela e tetos — nada de conteúdo nem público", () => {
    const c = completos({
      intervalo: { valores: { intervalo_segundos: 120, intervalo_variacao_segundos: 60 }, valido: true },
      tetoDiario: "50",
      janelaInicio: "8",
    });
    expect(corpoDoRitmo(c, false)).toEqual({
      intervalo_segundos: 120,
      intervalo_variacao_segundos: 60,
      janela_inicio_hora: 8,
      janela_fim_hora: null,
      teto_diario: 50,
      teto_horario: null,
    });
  });

  it("oficial: a velocidade, sem intervalo", () => {
    const c = completos({ velocidade: "rapida" });
    expect(corpoDoRitmo(c, true)).toEqual({
      velocidade: "rapida",
      janela_inicio_hora: null,
      janela_fim_hora: null,
      teto_diario: null,
      teto_horario: null,
    });
  });
});

describe("modo 'Uma lista que eu escolho'", () => {
  it("campanha salva com origens → lista: o filtro fica só com os escolhidos (+ exclusões e limite)", () => {
    const salva = completos({
      filtroSalvo: {
        origens: ["anuncio"],
        responsaveis: ["u1"],
        com_todas_tags: ["vip"],
        cadastrado_de: "2026-01-01",
        excluir_contatos: ["x1"],
        incluir_contatos: ["a", "b"],
      },
      comAlgumaTag: "cliente",
      funilDoPublico: "funil-1",
    });
    const filtro = filtroDosCampos(entrarNaLista(salva)) as Record<string, unknown>;
    expect(temRecorteNoFiltro(filtro)).toBe(false);
    expect(filtro.incluir_contatos).toEqual(["a", "b"]);
    expect(filtro.excluir_contatos).toEqual(["x1"]);
    expect(filtro.limite).toBe(100);
    for (const k of ["origens", "responsaveis", "com_todas_tags", "cadastrado_de"]) expect(filtro).not.toHaveProperty(k);
  });

  it("sem escolhidos, a lista não tem critério (o servidor recusaria o recorte vazio)", () => {
    const c = comEscolhidos(entrarNaLista(completos({ filtroSalvo: { origens: ["x"] } })), []);
    const passo2 = validarPasso(2, c, ctx());
    expect(passo2.publico).toBe("criterio");
  });
});
