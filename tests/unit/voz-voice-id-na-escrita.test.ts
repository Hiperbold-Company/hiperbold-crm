import { describe, expect, it } from "vitest";

import {
  AGENT_CONFIG_DEFAULTS,
  agentConfigSchema,
  agentPatchSchema,
} from "@/lib/ai/guardrails-schema";

/**
 * O formato do `voice_id` (`PADRAO_VOICE_ID`) vale na ESCRITA da voz do agente
 * (`config.voz_voice_id`), como já valia no PATCH da voz da empresa. Na LEITURA,
 * um valor antigo fora do padrão não pode reprovar o config inteiro (o editor e
 * o agente de voz caem nos defaults quando o `safeParse` falha): ele vira `null`
 * e o agente herda a voz da organização.
 */
describe("voz_voice_id — formato na escrita, tolerância na leitura", () => {
  it("PATCH do agente recusa texto que não é um voice_id", () => {
    for (const ruim of ["minha voz", "abc", "id1 id2 id3", "x".repeat(65), ""]) {
      const r = agentPatchSchema.safeParse({ config: { voz_voice_id: ruim } });
      expect(r.success, ruim).toBe(false);
    }
  });

  it("PATCH do agente aceita um voice_id no formato, sem espaço nas pontas, e null (herdar)", () => {
    const ok = agentPatchSchema.safeParse({ config: { voz_voice_id: "  21m00Tcm4TlvDq8ikWAM " } });
    expect(ok.success).toBe(true);
    expect(ok.success && ok.data.config?.voz_voice_id).toBe("21m00Tcm4TlvDq8ikWAM");
    expect(agentPatchSchema.safeParse({ config: { voz_voice_id: null } }).success).toBe(true);
  });

  it("PATCH de outra chave não inventa voz para o agente", () => {
    const r = agentPatchSchema.safeParse({ config: { temperature: 0.2 } });
    expect(r.success).toBe(true);
    expect(r.success && "voz_voice_id" in (r.data.config ?? {})).toBe(false);
  });

  it("leitura de config com valor antigo fora do padrão não derruba o resto do config", () => {
    const r = agentConfigSchema.safeParse({
      ...AGENT_CONFIG_DEFAULTS,
      voice: "cedar",
      voz_voice_id: "voz antiga com espaço",
    });
    expect(r.success).toBe(true);
    expect(r.success && r.data.voz_voice_id).toBeNull();
    expect(r.success && r.data.voice).toBe("cedar");
  });
});
