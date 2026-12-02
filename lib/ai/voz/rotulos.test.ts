import { describe, expect, it } from "vitest";

import { AGENT_VOICE_MODEL_OPTIONS, AGENT_VOICE_OPTIONS } from "@/lib/ai/guardrails-schema";
import { rotuloDaVoz, rotuloDoModeloDeVoz } from "./rotulos";

describe("rótulos de voz e modelo da ligação", () => {
  it("voz conhecida vira o nome próprio", () => {
    expect(rotuloDaVoz("marin")).toBe("Marin");
    expect(rotuloDaVoz("cedar")).toBe("Cedar");
  });

  it("modelo conhecido vira nome simples", () => {
    expect(rotuloDoModeloDeVoz("gpt-realtime")).toBe("GPT Realtime");
    expect(rotuloDoModeloDeVoz("gpt-realtime-2.1-mini")).toBe("GPT Realtime 2.1 Mini");
  });

  it("código desconhecido aparece como veio", () => {
    expect(rotuloDaVoz("voz-nova")).toBe("voz-nova");
    expect(rotuloDoModeloDeVoz("gpt-realtime-9")).toBe("gpt-realtime-9");
    // Nome de propriedade herdada não é rótulo.
    expect(rotuloDaVoz("toString")).toBe("toString");
  });

  it("toda opção da tela tem rótulo próprio, diferente do código", () => {
    for (const v of AGENT_VOICE_OPTIONS) expect(rotuloDaVoz(v)).not.toBe(v);
    for (const m of AGENT_VOICE_MODEL_OPTIONS) expect(rotuloDoModeloDeVoz(m)).not.toBe(m);
  });
});
