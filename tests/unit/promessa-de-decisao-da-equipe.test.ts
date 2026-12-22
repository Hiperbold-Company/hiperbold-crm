import { describe, expect, it } from "vitest";

import { prometeuPassagemSemPassar } from "@/lib/agent-engine/agent/promessa-de-passagem";
import {
  detectHumanHandoffPromise,
  detectHumanPromise,
} from "@/lib/agent-engine/guardrails/human-promise";

/** O corpus completo mora em `tests/invariants/case-promise-detector.test.ts`. */
describe("a decisão entregue à equipe é promessa", () => {
  it.each([
    "Não consigo confirmar por aqui: essa decisão é da equipe.",
    "A decisão é do nosso responsável.",
    "Isso está na alçada do gerente.",
    "Essa decisão cabe à equipe.",
    "Vou passar seu pedido para atendimento humano, que vai avaliar.",
  ])("%s", (frase) => {
    expect(detectHumanPromise(frase)).toBe(true);
    expect(detectHumanHandoffPromise(frase)).toBe(true);
  });

  it.each([
    "Para menores, é obrigatória a autorização do responsável legal.",
    "A decisão é sua, a equipe está à disposição.",
    "Após a aprovação do setor financeiro, o boleto é emitido.",
    "Nossa equipe pode ajudar com dúvidas no horário comercial",
  ])("frase institucional não é promessa: %s", (frase) => {
    expect(detectHumanPromise(frase)).toBe(false);
  });

  it("promessa de retorno continua promessa, mas não é passagem", () => {
    const frase = "Assim que liberarem eu te aviso.";
    expect(detectHumanPromise(frase)).toBe(true);
    expect(detectHumanHandoffPromise(frase)).toBe(false);
  });
});

describe("o que saiu no turno prometeu passar a conversa?", () => {
  it("nome cadastrado só conta como destino", () => {
    expect(prometeuPassagemSemPassar(["Vou falar com a Rosana agora."], ["Rosana"])).toBe(true);
    expect(prometeuPassagemSemPassar(["Vou encaminhar à Rosana agora."], ["Rosana"])).toBe(true);
    expect(prometeuPassagemSemPassar(["Vou te passar o preço."], ["preço"])).toBe(false);
    expect(prometeuPassagemSemPassar(["Vou te passar a garantia."], ["garantia"])).toBe(false);
    expect(prometeuPassagemSemPassar(["Vou te passar o desconto."], ["desconto", "dono"])).toBe(false);
  });

  it("oferta em pergunta não é promessa", () => {
    expect(prometeuPassagemSemPassar(["Quer que eu encaminhe para a equipe?"], [])).toBe(false);
  });
});
