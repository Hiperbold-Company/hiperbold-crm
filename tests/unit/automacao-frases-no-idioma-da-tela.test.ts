import { describe, expect, it } from "vitest";

import {
  ACOES_DE_CRM,
  REGRAS_NOVAS,
  fraseDaAcao,
  fraseDaOperacao,
  fraseDaRegraNova,
  nomeDoCampo,
  type NomesDaAutomacao,
} from "@/lib/automacoes/vocabulario";
import { traduzir } from "@/lib/i18n/dicionario";
import type { CrmAction, FieldOp } from "@/lib/automacoes/schemas";
import type { NovaConditionCheck } from "@/lib/followup/graph-schema";

/**
 * D-264: o resumo das caixas do editor de automação sai no idioma da tela, e em
 * português a frase é BYTE A BYTE a de antes. O que o cliente digitou (nome de
 * etapa, pessoa, tag, tarefa, automação) nunca é traduzido.
 */

const en = (texto: string) => traduzir(texto, "en");
const es = (texto: string) => traduzir(texto, "es");

const nomes: NomesDaAutomacao = {
  etapa: (id) => (id === "e1" ? "Implante" : null),
  funil: (id) => (id === "f1" ? "Vendas" : null),
  pessoa: (id) => (id === "p1" ? "Ana" : null),
  automacao: (id) => (id === "a1" ? "Boas-vindas" : null),
};

const acoes = (lista: unknown[]) => lista as CrmAction[];
const regras = (lista: unknown[]) => lista as NovaConditionCheck[];

// Um caso por tipo de ação; o teste de cobertura abaixo confere que nenhum tipo ficou de fora.
const ACOES: Array<[CrmAction, string, string]> = [
  ...(
    [
      [{ type: "create_deal", stage_id: "e1" }, "Criar negócio em Implante", "Create deal in Implante"],
      [{ type: "move_deal", stage_id: "e1" }, "Mover para Implante", "Move to Implante"],
      [{ type: "move_deal", stage_id: "outra" }, "Mover para etapa escolhida", "Move to selected stage"],
      [{ type: "win_deal" }, "Marcar o negócio como ganho", "Mark the deal as won"],
      [{ type: "lose_deal", reason: "x" }, "Marcar o negócio como perdido", "Mark the deal as lost"],
      [{ type: "add_tags", target: "lead", tags: ["Implant", "VIP"] }, "Adicionar “Implant”, “VIP”", "Add “Implant”, “VIP”"],
      [{ type: "remove_tags", target: "lead", tags: ["VIP"] }, "Remover “VIP”", "Remove “VIP”"],
      [{ type: "set_owner", mode: { m: "user", user_id: "p1" } }, "Responsável: Ana", "Owner: Ana"],
      [{ type: "set_owner", mode: { m: "user", user_id: "zz" } }, "Responsável: pessoa escolhida", "Owner: selected person"],
      [{ type: "set_owner", mode: { m: "round_robin" } }, "Responsável por rodízio", "Owner by round-robin"],
      [
        { type: "set_carteira", user_id: "p1", se_ja_tiver: "manter" },
        "Carteira: Ana (mantém o dono de quem já tem)",
        "Portfolio: Ana (keeps the owner of contacts that already have one)",
      ],
      [
        { type: "set_carteira", user_id: "zz", se_ja_tiver: "substituir" },
        "Carteira: vendedor escolhido (troca o dono de quem já tem)",
        "Portfolio: selected salesperson (replaces the owner of contacts that already have one)",
      ],
      [{ type: "assign_conversation", user_id: "p1", todas: true }, "Atribuir todas as conversas a Ana", "Assign all conversations to Ana"],
      [{ type: "assign_conversation", user_id: "p1" }, "Atribuir a conversa a Ana", "Assign the conversation to Ana"],
      [{ type: "notify", to: "owner" }, "Avisar a equipe", "Notify the team"],
      [{ type: "notify_whatsapp", to: "owner" }, "Avisar o responsável no WhatsApp", "Notify the owner on WhatsApp"],
      [{ type: "notify_whatsapp", to: ["p1", "zz"] }, "Avisar no WhatsApp: Ana, pessoa escolhida", "Notify on WhatsApp: Ana, selected person"],
      [{ type: "create_task", title: "Ligar" }, "Criar tarefa “Ligar”", "Create task “Ligar”"],
      [{ type: "add_note", body: "x", target: "lead" }, "Adicionar nota", "Add note"],
      [{ type: "start_automation", pointer_id: "a1" }, "Iniciar a automação “Boas-vindas”", "Start the automation “Boas-vindas”"],
      [{ type: "start_automation", pointer_id: "zz" }, "Iniciar a automação “escolhida”", "Start the automation “selected”"],
    ] as Array<[unknown, string, string]>
  ).map(([a, pt, ing]) => [acoes([a])[0]!, pt, ing] as [CrmAction, string, string]),
];

describe("frase da ação de CRM", () => {
  it.each(ACOES.map((c) => [c[0].type, ...c] as const))("%s: português igual ao de antes, inglês em inglês", (_tipo, acao, pt, ing) => {
    expect(fraseDaAcao(acao, nomes)).toBe(pt);
    expect(fraseDaAcao(acao, nomes, (s) => s)).toBe(pt);
    expect(fraseDaAcao(acao, nomes, en)).toBe(ing);
  });

  it("cada tipo de ação do vocabulário tem caso, e em espanhol nenhuma frase fica em português", () => {
    expect(new Set(ACOES.map((c) => c[0].type))).toEqual(new Set(Object.keys(ACOES_DE_CRM)));
    for (const [acao, pt] of ACOES) {
      const frase = fraseDaAcao(acao, nomes, es);
      if (pt !== "Avisar a equipe") expect(frase).not.toBe(pt);
    }
  });

  it("o que o cliente digitou não é traduzido nem reinterpretado", () => {
    const acao = acoes([{ type: "create_task", title: "Criar tarefa {nome} $& “x”" }])[0]!;
    expect(fraseDaAcao(acao, nomes, en)).toBe("Create task “Criar tarefa {nome} $& “x””");
    const acaoDeEtapa = acoes([{ type: "move_deal", stage_id: "e1" }])[0]!;
    const comNome = { etapa: () => "Mover para {etapa} $1" } satisfies NomesDaAutomacao;
    expect(fraseDaAcao(acaoDeEtapa, comNome, en)).toBe("Move to Mover para {etapa} $1");
  });
});

const REGRAS: Array<[NovaConditionCheck, string, string]> = (
  [
    [{ kind: "field", field: { scope: "contact", key: "email" }, op: "contains", value: "@x" }, "E-mail do contato contém “@x”", "Contact's email contains “@x”"],
    [{ kind: "field", field: { scope: "lead", key: "stage_id" }, op: "empty" }, "Etapa do negócio está vazio", "Deal stage is empty"],
    [{ kind: "field", field: { scope: "lead_custom", key: "plano" }, op: "eq", value: "Pro" }, "Campo do negócio “plano” é igual a “Pro”", "Deal field “plano” is equal to “Pro”"],
    [{ kind: "field", field: { scope: "contact_custom", key: "cor" }, op: "has_value" }, "Campo do contato “cor” tem valor", "Contact field “cor” has value"],
    [{ kind: "field", field: { scope: "var", path: "gatilho.valor" }, op: "gt", value: "3" }, "Variável {{gatilho.valor}} é maior que “3”", "Variable {{gatilho.valor}} is greater than “3”"],
    [{ kind: "tag", target: "lead", op: "has_any", tags: ["A", "B"] }, "O negócio tem alguma das tags “A”, “B”", "The deal has any of the tags “A”, “B”"],
    [{ kind: "tag", target: "contact", op: "has_all", tags: ["A"] }, "O contato tem todas as tags “A”", "The contact has all of the tags “A”"],
    [{ kind: "tag", target: "contact", op: "has_none", tags: ["A"] }, "O contato não tem as tags “A”", "The contact does not have the tags “A”"],
    [{ kind: "stage", op: "in", stage_ids: ["e1", "zz"] }, "O negócio está em Implante, etapa", "The deal is in Implante, step"],
    [{ kind: "stage", op: "not_in", stage_ids: ["e1"] }, "O negócio não está em Implante", "The deal is not in Implante"],
    [{ kind: "open_deal_in_pipeline", pipeline_id: "f1" }, "Tem negócio aberto no funil Vendas", "Has an open deal in the pipeline Vendas"],
    [{ kind: "open_deal_in_pipeline", pipeline_id: "zz" }, "Tem negócio aberto no funil escolhido", "Has an open deal in the pipeline selected"],
    [{ kind: "deal_exists" }, "O contato já tem algum negócio", "The contact already has a deal"],
    [{ kind: "deal_status", status: "open" }, "O negócio está em aberto", "The deal is open"],
    [{ kind: "deal_status", status: "won" }, "O negócio está ganho", "The deal is won"],
    [{ kind: "deal_status", status: "lost" }, "O negócio está perdido", "The deal is lost"],
    [{ kind: "lost_reason", op: "eq", value: "  " }, "O motivo da perda é (a preencher)", "The loss reason is (to be filled in)"],
    [{ kind: "lost_reason", op: "neq", value: "  " }, "O motivo da perda não é (a preencher)", "The loss reason is not (to be filled in)"],
    [
      { kind: "window_open" },
      "A janela de 24h do WhatsApp está aberta (dá para mandar texto livre)",
      "The WhatsApp 24-hour session is open (free text can be sent)",
    ],
    [{ kind: "carteira", op: "tem" }, "Contato tem carteira", "Contact has a portfolio owner"],
    [{ kind: "carteira", op: "sem" }, "Contato sem carteira", "Contact has no portfolio owner"],
    [
      { kind: "business_hours", weekdays: [6, 1], start: "09:00", end: "18:00" },
      "Agora está entre 09:00 e 18:00 (Seg, Sáb), no fuso da organização",
      "Now is between 09:00 and 18:00 (Mon, Sat), in the organization's time zone",
    ],
    [
      { kind: "business_hours", weekdays: [], start: "09:00", end: "" },
      "Agora está entre 09:00 e --:--, no fuso da organização",
      "Now is between 09:00 and --:--, in the organization's time zone",
    ],
  ] as unknown[]
).map((c) => c as [NovaConditionCheck, string, string]);

describe("frase da condição", () => {
  it.each(REGRAS.map((c) => [c[0].kind, ...c] as const))("%s: português igual ao de antes, inglês em inglês", (_tipo, regra, pt, ing) => {
    expect(fraseDaRegraNova(regra, nomes)).toBe(pt);
    expect(fraseDaRegraNova(regra, nomes, (s) => s)).toBe(pt);
    expect(fraseDaRegraNova(regra, nomes, en)).toBe(ing);
  });

  it("cada tipo de condição do vocabulário tem caso", () => {
    expect(new Set(REGRAS.map((c) => c[0].kind))).toEqual(new Set(Object.keys(REGRAS_NOVAS)));
  });

  it("em espanhol a frase também sai traduzida", () => {
    for (const [regra, pt] of REGRAS) expect(fraseDaRegraNova(regra, nomes, es)).not.toBe(pt);
  });
});

describe("frase da operação de campo e nome do campo", () => {
  const ops: Array<[FieldOp, string, string]> = [
    [{ target: { scope: "contact", key: "name" }, op: "clear" } as FieldOp, "Limpar Nome do contato", "Clear Contact name"],
    [{ target: { scope: "lead_custom", key: "x" }, op: "set", value: "1" } as FieldOp, "Campo do negócio “x” = “1”", "Deal field “x” = “1”"],
    [{ target: { scope: "lead", key: "tags" }, op: "append", value: "a" } as FieldOp, "Tags do negócio + “a”", "Deal tags + “a”"],
    [{ target: { scope: "lead_custom", key: "n" }, op: "increment", value: "2" } as FieldOp, "Campo do negócio “n” + 2", "Deal field “n” + 2"],
  ];

  it.each(ops)("%j", (op, pt, ing) => {
    expect(fraseDaOperacao(op)).toBe(pt);
    expect(fraseDaOperacao(op, en)).toBe(ing);
  });

  it("nomeDoCampo sem tradutor devolve o português do servidor", () => {
    expect(nomeDoCampo({ scope: "var", path: "a.b" })).toBe("Variável {{a.b}}");
    expect(nomeDoCampo({ scope: "contact", key: "phone_number" })).toBe("Telefone do contato");
  });
});
