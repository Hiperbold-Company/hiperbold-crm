import { describe, expect, it } from "vitest";

import {
  assumirPreencheCarteira,
  atendimentoConfigPatchSchema,
  atribuicaoPorIntegracaoPreencheCarteira,
  mesclarSettingsDeAtendimento,
  routingConfigSchema,
} from "@/lib/schemas/routing";

describe.each([
  ["claim_fills_empty_carteira", assumirPreencheCarteira],
  ["integration_assign_fills_empty_carteira", atribuicaoPorIntegracaoPreencheCarteira],
] as const)("a chave %s (preenche a carteira vazia)", (chave, ler) => {
  it("desligada de fábrica", () => {
    expect(routingConfigSchema.parse({})[chave]).toBe(false);
  });

  it("o leitor só liga com o booleano true e nunca lança", () => {
    expect(ler({ routing: { [chave]: true } })).toBe(true);
    for (const ruim of [undefined, null, "x", {}, { routing: null }, { routing: "x" }, { routing: { [chave]: "true" } }, { routing: { [chave]: 1 } }]) {
      expect(ler(ruim)).toBe(false);
    }
  });

  it("corpo antigo (sem a chave) preserva o que já valia, ligado ou desligado", () => {
    const antigo = atendimentoConfigPatchSchema.parse({ mode: "round_robin", max_retries: 3, backoff_seconds: 30 });
    const ligado = mesclarSettingsDeAtendimento({ routing: { [chave]: true } }, antigo);
    expect(ligado.routing[chave]).toBe(true);
    const desligado = mesclarSettingsDeAtendimento({}, antigo);
    expect(desligado.routing[chave]).toBe(false);
  });

  it("o corpo novo liga e desliga", () => {
    const base = { mode: "round_robin", max_retries: 3, backoff_seconds: 30 } as const;
    const liga = mesclarSettingsDeAtendimento({}, atendimentoConfigPatchSchema.parse({ ...base, [chave]: true }));
    expect(liga.routing[chave]).toBe(true);
    const desliga = mesclarSettingsDeAtendimento(liga.settings, atendimentoConfigPatchSchema.parse({ ...base, [chave]: false }));
    expect(desliga.routing[chave]).toBe(false);
  });
});
