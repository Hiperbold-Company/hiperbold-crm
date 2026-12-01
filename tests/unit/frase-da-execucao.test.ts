import { describe, expect, it } from "vitest";

import { fraseDaExecucao, type ContextoDaFrase } from "@/lib/ai/execucoes/frase-da-execucao";

const ETAPA = "44444444-4444-4444-8444-444444444444";
const ctx: ContextoDaFrase = {
  t: (x) => x,
  etapas: new Map([[ETAPA, "Proposta"]]),
  fuso: "America/Sao_Paulo",
};
type Chamada = [string, Record<string, unknown>?];
const passo = (...chamadas: Chamada[]) => [
  { step: 0, tool_calls: chamadas.map(([tool_name, args]) => ({ tool_name, args: args ?? {} })) },
];

describe("fraseDaExecucao", () => {
  const casos: Array<[Chamada, string]> = [
    [["crm_move_lead_stage", { to_stage_id: ETAPA }], "Moveu o negócio para Proposta"],
    [["crm_move_lead_stage", { to_stage_id: "desconhecida" }], "Moveu o negócio de etapa"],
    [["crm_send_whatsapp_message"], "Respondeu o cliente"],
    [["crm_request_human_handoff"], "Passou para atendimento humano"],
    [["crm_book_appointment", { starts_at: "2026-12-12T17:00:00Z" }], "Agendou consulta para 12/12 14:00"],
    [["crm_book_appointment"], "Agendou um atendimento"],
    [["crm_reschedule_appointment", { new_starts_at: "2026-12-13T12:30:00Z" }], "Remarcou o atendimento para 13/12 09:30"],
    [["crm_cancel_appointment"], "Cancelou um atendimento"],
    [["crm_confirm_appointment"], "Confirmou um atendimento"],
    [["crm_create_lead"], "Criou um negócio"],
    [["crm_update_lead"], "Atualizou o negócio"],
    [["crm_assign_conversation"], "Atribuiu a conversa a um atendente"],
    [["crm_schedule_followup"], "Programou um acompanhamento"],
  ];
  it.each(casos)("%j vira a frase certa", (chamada, esperada) => {
    expect(fraseDaExecucao(passo(chamada), ctx)).toBe(esperada);
  });

  it("aceita a lista plana de chamadas", () => {
    expect(fraseDaExecucao([{ tool_name: "crm_send_whatsapp_message", args: {} }], ctx)).toBe("Respondeu o cliente");
  });

  it("efeito vence leitura, e a leitura sozinha vira consulta", () => {
    expect(fraseDaExecucao(passo(["crm_get_lead"], ["crm_list_stages"], ["crm_create_lead"]), ctx)).toBe(
      "Criou um negócio",
    );
    expect(fraseDaExecucao(passo(["crm_get_lead"], ["crm_search_contacts"]), ctx)).toBe(
      "Consultou informações do CRM",
    );
  });

  it("várias ações: a mais relevante e 'e mais N ações'", () => {
    const quatro = passo(
      ["crm_send_whatsapp_message"],
      ["crm_move_lead_stage", { to_stage_id: ETAPA }],
      ["crm_update_lead"],
      ["crm_get_lead"],
    );
    expect(fraseDaExecucao(quatro, ctx)).toBe("Moveu o negócio para Proposta e mais 2 ações");
    expect(fraseDaExecucao(passo(["crm_send_whatsapp_message"], ["crm_create_lead"]), ctx)).toBe(
      "Criou um negócio e mais 1 ação",
    );
  });

  it("ferramenta desconhecida vira frase genérica com o nome cru", () => {
    expect(fraseDaExecucao(passo(["crm_faz_algo_novo"]), ctx)).toBe("Usou a ferramenta crm_faz_algo_novo");
    expect(fraseDaExecucao(passo(["crm_faz_algo_novo"], ["crm_send_whatsapp_message"]), ctx)).toBe(
      "Respondeu o cliente e mais 1 ação",
    );
  });

  it("sem ferramenta, ou entrada inválida", () => {
    expect(fraseDaExecucao([], ctx)).toBe("Respondeu sem usar ferramentas");
    expect(fraseDaExecucao(null, ctx)).toBe("Respondeu sem usar ferramentas");
    expect(fraseDaExecucao("lixo", ctx)).toBe("Respondeu sem usar ferramentas");
  });

  it("passa pelo tradutor, com os valores trocados depois", () => {
    const en = {
      ...ctx,
      t: (x: string) => (x === "Moveu o negócio para {etapa}" ? "Moved the deal to {etapa}" : x),
    };
    expect(fraseDaExecucao(passo(["crm_move_lead_stage", { to_stage_id: ETAPA }]), en)).toBe(
      "Moved the deal to Proposta",
    );
  });
});
