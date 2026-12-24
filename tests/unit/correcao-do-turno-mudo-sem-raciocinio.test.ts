import { readFileSync } from "node:fs";
import { join } from "node:path";

import type { ModelMessage } from "ai";
import { describe, expect, it } from "vitest";

import { semRaciocinio } from "@/lib/agent-engine/agent/prune-tool-results";
import { precoDoModelo } from "@/lib/agent-engine/edge/llm/pricing";

// A correção do turno mudo reenvia a fita do turno com uma ferramenta a mais
// (`finish_without_reply`). O bloco de raciocínio é assinado contra a conversa em que nasceu
// (system + tools + prefixo); com outra lista de tools a Anthropic recusa com
// "Invalid signature in thinking block ... The tools list differs" (HTTP 400), o job
// repete o turno inteiro até o teto de tentativas e morre.
const fita = [
  {
    role: "assistant",
    content: [
      { type: "reasoning", text: "pensando...", providerOptions: { anthropic: { signature: "assinatura-da-conversa-A" } } },
      { type: "tool-call", toolCallId: "t1", toolName: "crm_add_note", input: { text: "nota" } },
    ],
  },
  {
    role: "tool",
    content: [{ type: "tool-result", toolCallId: "t1", toolName: "crm_add_note", output: { type: "text", value: "ok" } }],
  },
  {
    role: "assistant",
    content: [
      { type: "reasoning", text: "", providerOptions: { anthropic: { redactedData: "xxxx" } } },
      { type: "text", text: "Nada a responder." },
    ],
  },
] as unknown as ModelMessage[];

describe("semRaciocinio — a fita que a correção do turno mudo reenvia", () => {
  it("Anthropic: tira o raciocínio (assinado e redacted) e mantém tool-call, tool-result e texto como estão", () => {
    const out = semRaciocinio(fita);
    const tipos = out.map((m) => [m.role, (m.content as { type: string }[]).map((p) => p.type)]);
    expect(tipos).toEqual([
      ["assistant", ["tool-call"]],
      ["tool", ["tool-result"]],
      ["assistant", ["text"]],
    ]);
    expect(JSON.stringify(out)).not.toContain("assinatura-da-conversa-A");
  });

  it("mensagem do assistant só com raciocínio é omitida, e a fita original não é alterada", () => {
    const so = [
      {
        role: "assistant",
        content: [{ type: "reasoning", text: "x", providerOptions: { anthropic: { signature: "s" } } }],
      },
    ] as unknown as ModelMessage[];
    expect(semRaciocinio(so)).toEqual([]);
    expect((fita[0]!.content as unknown[]).length).toBe(2);
  });

  it.each([
    ["openai", { itemId: "rs_1", reasoningEncryptedContent: "cifrado" }, { itemId: "msg_1" }],
    ["google", { thoughtSignature: "assinatura-g" }, { thoughtSignature: "assinatura-g2" }],
  ])("%s: a fita sai idêntica, com raciocínio e metadados na mesma ordem", (provedor, doRaciocinio, doResto) => {
    const original = [
      {
        role: "assistant",
        content: [
          { type: "reasoning", text: "pensando...", providerOptions: { [provedor]: doRaciocinio } },
          { type: "text", text: "Vou anotar.", providerOptions: { [provedor]: doResto } },
          { type: "tool-call", toolCallId: "t1", toolName: "crm_add_note", input: {}, providerOptions: { [provedor]: doResto } },
        ],
      },
      { role: "assistant", content: [{ type: "reasoning", text: "só pensou", providerOptions: { [provedor]: doRaciocinio } }] },
    ] as unknown as ModelMessage[];

    expect(semRaciocinio(original)).toEqual(structuredClone(original));
  });
});

describe("tabela de preço conhece a geração 5.6", () => {
  it.each([
    ["claude-sonnet-5-6", "claude-sonnet-5-5"],
    ["claude-opus-5-6", "claude-opus-5-5"],
  ])("%s tem tarifa de cache própria, igual à de %s", (novo, anterior) => {
    expect(precoDoModelo(novo)).toEqual(precoDoModelo(anterior));
    expect(precoDoModelo(novo)?.cacheRead).toBeGreaterThan(0);
  });
});

// Contrato de fonte, como em `correcao-do-turno-mudo-so-escala-com-falha.test.ts`: a chamada fica no
// meio do closure do turno, e a prova por comportamento é o invariante (precisa de Postgres).
describe("a correção do turno mudo usa a fita sem raciocínio", () => {
  it("nenhuma chamada reenvia a fita crua do turno", () => {
    const turno = readFileSync(join(process.cwd(), "lib/agent-engine/agent/inbound-turn.ts"), "utf8");
    expect(turno).toContain("...semRaciocinio(turn.result.responseMessages), pedidoDeCorrecao]");
    expect(turno).not.toContain("...turn.result.responseMessages, pedidoDeCorrecao]");
  });
});
