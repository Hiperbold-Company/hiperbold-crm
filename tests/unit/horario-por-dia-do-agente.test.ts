/**
 * HORÁRIO DO AGENTE QUE PASSA DA MEIA-NOITE, E POR DIA DA SEMANA.
 *
 * O defeito: a tela deixava gravar 18:00–08:00 ("atender só à noite") e o motor
 * descartava a janela (`fim <= início` ⇒ sem janela), então a IA respondia a
 * QUALQUER hora. Agora a tela grava a grade `horario_por_dia` (um par por dia;
 * fim < início vira o dia, fim == início é o dia inteiro) e o par antigo vira
 * espelho. Agente antigo, sem grade, continua com o comportamento de hoje até
 * alguém salvar.
 *
 * Todo cenário tem um instante FECHADO com a espera exata: o código antigo
 * falha aberto, então só "aberto" passaria nele também.
 *
 * Datas no fuso de São Paulo (UTC-3): 2026-08-17 é segunda; 2026-08-22 sábado;
 * 2026-08-23 domingo.
 */
import { describe, expect, it } from "vitest";

import {
  inicioDoPeriodoFechado,
  lerJanelaDeAtendimento,
  msAteAJanelaAbrir,
  type JanelaDeAtendimento,
} from "@/lib/agent-engine/agent/janela-de-atendimento";
import {
  comGrade,
  espelhoDaGrade,
  gradeDoHorario,
  horarioForaDaJanelaComum,
  horarioParaGravar,
  publicadaIgnoraOHorario,
  type GradeDeHorario,
  type HorarioComGrade,
} from "@/lib/ai/agents/horario-por-dia";
import { versionCreateSchema } from "@/lib/ai/agents/validation";

const FUSO = "America/Sao_Paulo";
const DIA: Record<string, string> = {
  seg: "2026-08-17",
  ter: "2026-08-18",
  qua: "2026-08-19",
  qui: "2026-08-20",
  sex: "2026-08-21",
  sab: "2026-08-22",
  dom: "2026-08-23",
  seg2: "2026-08-24",
};
const em = (dia: keyof typeof DIA, hhmm: string) => new Date(`${DIA[dia]}T${hhmm}:00-03:00`);
const H = 60 * 60_000;
const MIN = 60_000;

/** O `business_hours` exatamente como a tela grava: grade + espelho. */
function gravadoPelaTela(grade: GradeDeHorario) {
  return horarioParaGravar(
    comGrade({ timezone: FUSO, start: "08:00", end: "20:00", weekdays: [1, 2, 3, 4, 5] }, grade),
  )!;
}

/** O caminho inteiro: o que a tela grava → Zod do servidor → leitura do motor. */
function janelaDe(grade: GradeDeHorario): JanelaDeAtendimento {
  const trigger = versionCreateSchema.shape.trigger_config.parse({
    events: ["message"],
    filters: { business_hours: gravadoPelaTela(grade) },
  });
  const janela = lerJanelaDeAtendimento(trigger);
  expect(janela).not.toBeNull();
  return janela!;
}

describe("segunda 18:00 → terça 08:00", () => {
  const janela = janelaDe({ "1": { start: "18:00", end: "08:00" } });

  it("o Zod do servidor não descarta a grade", () => {
    expect(janela.horarioPorDia).toEqual({ 1: { start: "18:00", end: "08:00" } });
  });

  it("aberta na noite de segunda e na madrugada de terça", () => {
    expect(msAteAJanelaAbrir(janela, em("seg", "18:00"))).toBeNull();
    expect(msAteAJanelaAbrir(janela, em("seg", "23:30"))).toBeNull();
    expect(msAteAJanelaAbrir(janela, em("ter", "03:00"))).toBeNull();
    expect(msAteAJanelaAbrir(janela, em("ter", "07:59"))).toBeNull();
  });

  it("fechada antes de abrir e depois das 08:00 de terça, com a espera exata", () => {
    expect(msAteAJanelaAbrir(janela, em("seg", "17:00"))).toBe(1 * H);
    expect(msAteAJanelaAbrir(janela, em("ter", "08:00"))).toBe((6 * 24 + 10) * H);
    expect(msAteAJanelaAbrir(janela, em("ter", "12:00"))).toBe((6 * 24 + 6) * H);
  });

  it("o período fechado começa às 08:00 de terça (régua do aviso de fora do horário)", () => {
    expect(inicioDoPeriodoFechado(janela, em("ter", "12:00"))).toEqual(em("ter", "08:00"));
  });
});

describe("seg a sex à noite e o fim de semana inteiro", () => {
  const noite = { start: "18:00", end: "08:00" };
  const inteiro = { start: "00:00", end: "00:00" };
  const janela = janelaDe({
    "1": noite,
    "2": noite,
    "3": noite,
    "4": noite,
    "5": noite,
    "6": inteiro,
    "0": inteiro,
  });

  it("sábado e domingo abertos o dia inteiro", () => {
    expect(msAteAJanelaAbrir(janela, em("sab", "00:00"))).toBeNull();
    expect(msAteAJanelaAbrir(janela, em("sab", "12:00"))).toBeNull();
    expect(msAteAJanelaAbrir(janela, em("dom", "23:59"))).toBeNull();
  });

  it("fechado no meio do dia útil, até as 18:00", () => {
    expect(msAteAJanelaAbrir(janela, em("qua", "12:00"))).toBe(6 * H);
    expect(msAteAJanelaAbrir(janela, em("seg2", "00:00"))).toBe(18 * H);
  });
});

describe("dia desligado", () => {
  const janela = janelaDe({
    "1": { start: "08:00", end: "18:00" },
    "3": { start: "08:00", end: "18:00" },
  });

  it("terça (fora da grade) fica fechada, mesmo com o espelho dizendo seg–sex antes", () => {
    expect(msAteAJanelaAbrir(janela, em("ter", "10:00"))).toBe(22 * H);
  });

  it("quarta abre normalmente", () => {
    expect(msAteAJanelaAbrir(janela, em("qua", "10:00"))).toBeNull();
  });
});

describe("virada no fim da semana", () => {
  it("domingo 22:00 → segunda 06:00 (índice 0 → 1)", () => {
    const janela = janelaDe({ "0": { start: "22:00", end: "06:00" } });
    expect(msAteAJanelaAbrir(janela, em("dom", "23:00"))).toBeNull();
    expect(msAteAJanelaAbrir(janela, em("seg2", "05:59"))).toBeNull();
    expect(msAteAJanelaAbrir(janela, em("seg2", "06:00"))).toBe((6 * 24 + 16) * H);
    expect(msAteAJanelaAbrir(janela, em("dom", "21:00"))).toBe(1 * H);
  });

  it("sábado 20:00 → domingo 02:00 (índice 6 → 0)", () => {
    const janela = janelaDe({ "6": { start: "20:00", end: "02:00" } });
    expect(msAteAJanelaAbrir(janela, em("dom", "01:30"))).toBeNull();
    expect(msAteAJanelaAbrir(janela, em("dom", "02:00"))).toBe((6 * 24 + 18) * H);
  });
});

describe("início igual ao fim é o dia inteiro", () => {
  it("quarta 09:00–09:00 cobre de quarta 09:00 até quinta 08:59", () => {
    const janela = janelaDe({ "3": { start: "09:00", end: "09:00" } });
    expect(msAteAJanelaAbrir(janela, em("qui", "08:59"))).toBeNull();
    expect(msAteAJanelaAbrir(janela, em("qui", "09:00"))).toBe((6 * 24) * H);
  });
});

describe("agente antigo, sem grade: o comportamento de hoje", () => {
  const trigger = (bh: unknown) => ({ events: ["message"], filters: { business_hours: bh } });

  it("par 08:00–18:00 seg–sex continua igual", () => {
    const janela = lerJanelaDeAtendimento(
      trigger({ timezone: FUSO, start: "08:00", end: "18:00", weekdays: [1, 2, 3, 4, 5] }),
    )!;
    expect(janela).toEqual({ timezone: FUSO, start: "08:00", end: "18:00", weekdays: [1, 2, 3, 4, 5] });
    expect(msAteAJanelaAbrir(janela, em("ter", "21:55"))).toBe((10 * 60 + 5) * MIN);
    expect(inicioDoPeriodoFechado(janela, em("ter", "21:55"))).toEqual(em("ter", "18:00"));
  });

  it("par 18:00–08:00 sem grade segue SEM janela (responde a qualquer hora) até salvar", () => {
    expect(
      lerJanelaDeAtendimento(trigger({ timezone: FUSO, start: "18:00", end: "08:00", weekdays: [1] })),
    ).toBeNull();
    expect(publicadaIgnoraOHorario(trigger({ timezone: FUSO, start: "18:00", end: "08:00", weekdays: [1] }))).toBe(
      true,
    );
  });

  it("ao salvar pela tela, o mesmo par vira grade e passa a valer", () => {
    const salvo = horarioParaGravar<HorarioComGrade>({ timezone: FUSO, start: "18:00", end: "08:00", weekdays: [1] })!;
    expect(salvo.horario_por_dia).toEqual({ "1": { start: "18:00", end: "08:00" } });
    expect(salvo.start < salvo.end).toBe(true); // espelho nunca invertido
    expect(publicadaIgnoraOHorario(trigger(salvo))).toBe(false);
    const janela = lerJanelaDeAtendimento(trigger(salvo))!;
    expect(msAteAJanelaAbrir(janela, em("ter", "12:00"))).toBe((6 * 24 + 6) * H);
  });
});

describe("falha aberta", () => {
  const trigger = (bh: unknown) => ({ events: ["message"], filters: { business_hours: bh } });
  const base = { timezone: FUSO, start: "08:00", end: "18:00", weekdays: [1] };

  it.each([
    ["chave fora de 0–6", { "7": { start: "08:00", end: "18:00" } }],
    ["hora torta", { "1": { start: "8h", end: "18:00" } }],
    ["hora vazia", { "1": { start: "", end: "18:00" } }],
    ["lista em vez de mapa", [{ start: "08:00", end: "18:00" }]],
  ])("grade com %s ⇒ sem janela", (_n, grade) => {
    expect(lerJanelaDeAtendimento(trigger({ ...base, horario_por_dia: grade }))).toBeNull();
  });

  it("fuso inválido com grade ⇒ sem janela", () => {
    expect(
      lerJanelaDeAtendimento(
        trigger({ ...base, timezone: "Lua/Base", horario_por_dia: { "1": { start: "18:00", end: "08:00" } } }),
      ),
    ).toBeNull();
  });

  it("grade vazia ⇒ vale o par de antes", () => {
    expect(lerJanelaDeAtendimento(trigger({ ...base, horario_por_dia: {} }))).toEqual(base);
  });

  it("espelho invertido vindo da API não derruba uma grade válida", () => {
    const janela = lerJanelaDeAtendimento(
      trigger({ ...base, start: "22:00", end: "02:00", horario_por_dia: { "1": { start: "08:00", end: "18:00" } } }),
    );
    expect(janela).not.toBeNull();
    expect(msAteAJanelaAbrir(janela!, em("seg", "10:00"))).toBeNull();
  });
});

describe("contrato de gravação da tela", () => {
  it("agente antigo abre com a grade montada do par e dos dias", () => {
    expect(gradeDoHorario({ timezone: FUSO, start: "08:00", end: "18:00", weekdays: [1, 3] })).toEqual({
      "1": { start: "08:00", end: "18:00" },
      "3": { start: "08:00", end: "18:00" },
    });
  });

  it("espelho: primeiro dia que não vira o dia; todos viram ⇒ 00:00–23:59", () => {
    const anterior = { start: "08:00", end: "18:00" };
    expect(
      espelhoDaGrade(
        { "1": { start: "18:00", end: "08:00" }, "6": { start: "09:00", end: "13:00" } },
        anterior,
      ),
    ).toEqual({ start: "09:00", end: "13:00", weekdays: [1, 6] });
    expect(espelhoDaGrade({ "0": { start: "22:00", end: "06:00" } }, anterior)).toEqual({
      start: "00:00",
      end: "23:59",
      weekdays: [0],
    });
  });

  it("gravar de novo não muda nada (idempotente)", () => {
    const uma = gravadoPelaTela({ "1": { start: "18:00", end: "08:00" } });
    expect(horarioParaGravar(uma)).toEqual(uma);
  });

  it("aviso da conexão: só quando algum dia passa das 22:00 ou começa antes das 07:00", () => {
    expect(horarioForaDaJanelaComum({ "1": { start: "08:00", end: "18:00" } })).toBe(false);
    expect(horarioForaDaJanelaComum({ "1": { start: "08:00", end: "22:00" } })).toBe(false);
    expect(horarioForaDaJanelaComum({ "1": { start: "08:00", end: "22:30" } })).toBe(true);
    expect(horarioForaDaJanelaComum({ "1": { start: "06:30", end: "12:00" } })).toBe(true);
    expect(horarioForaDaJanelaComum({ "1": { start: "18:00", end: "08:00" } })).toBe(true);
  });
});

describe("horário ligado sem nenhum dia ligado", () => {
  const parse = (bh: unknown) =>
    versionCreateSchema.shape.trigger_config.safeParse({ events: ["message"], filters: { business_hours: bh } });
  const base = { timezone: FUSO, start: "08:00", end: "18:00" };

  it("o servidor recusa: grade vazia e nenhum dia (a IA responderia sempre)", () => {
    const r = parse({ ...base, weekdays: [], horario_por_dia: {} });
    expect(r.success).toBe(false);
    expect(JSON.stringify(r.error?.issues)).toContain(
      "Ligue pelo menos um dia ou desligue o horário de funcionamento.",
    );
    expect(parse({ ...base, weekdays: [] }).success).toBe(false);
  });

  it("aceita com um dia na grade, ou com o par antigo e dias marcados, ou desligado", () => {
    expect(parse({ ...base, weekdays: [], horario_por_dia: { "6": { start: "00:00", end: "00:00" } } }).success).toBe(true);
    expect(parse({ ...base, weekdays: [1] }).success).toBe(true);
    expect(parse(null).success).toBe(true);
  });
});

describe("fuso que não existe (auditoria do item 161)", () => {
  // O motor lê fuso inexistente como "sem janela" (ver "fuso inválido com grade ⇒
  // sem janela" acima): gravá-lo faria a IA responder a qualquer hora com a tela
  // mostrando o horário salvo. O servidor recusa na entrada.
  const parse = (timezone: string) =>
    versionCreateSchema.shape.trigger_config.safeParse({
      events: ["message"],
      filters: { business_hours: { timezone, start: "08:00", end: "18:00", weekdays: [1] } },
    });

  it.each(["Lua/Base", "America/Sao_Paul", "", "   "])("recusa %j com a frase clara", (fuso) => {
    const r = parse(fuso);
    expect(r.success).toBe(false);
    expect(JSON.stringify(r.error?.issues)).toContain(
      "Fuso horário inválido. Escolha um fuso da lista, como America/Sao_Paulo.",
    );
  });

  it.each([FUSO, "America/Manaus", "Europe/Lisbon", "UTC"])("aceita %s", (fuso) => {
    expect(parse(fuso).success).toBe(true);
  });
});
