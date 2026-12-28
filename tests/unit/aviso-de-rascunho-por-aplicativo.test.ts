/** Rascunho salvo por chave de API ou aplicativo abre UM aviso na Central; pela tela, nenhum. */
import { describe, expect, it } from "vitest";

import { avisaRascunhoPorAplicativo } from "@/lib/ai/agents/aviso-de-rascunho-por-aplicativo";

type Linha = Record<string, unknown>;

function banco() {
  const avisos: Linha[] = [];
  const tabelas: Record<string, Linha[]> = {
    ai_agents: [{ id: "a1", organization_id: "org-1", name: "Sofia" }],
    organizations: [{ id: "org-1", locale: "pt-BR" }],
    agent_inbox_items: avisos,
  };
  const client = {
    from(tabela: string) {
      const filtros: Array<(l: Linha) => boolean> = [];
      const ler = () => tabelas[tabela]!.filter((l) => filtros.every((f) => f(l)));
      const q = {
        select: () => q,
        eq(c: string, v: unknown) { filtros.push((l) => l[c] === v); return q; },
        in(c: string, v: unknown[]) { filtros.push((l) => v.includes(l[c])); return q; },
        limit: async () => ({ data: ler(), error: null }),
        maybeSingle: async () => ({ data: ler()[0] ?? null, error: null }),
        async insert(l: Linha) { avisos.push({ status: "open", ...l }); return { error: null }; },
      };
      return q;
    },
  };
  return { client: client as never, avisos };
}
const entrada = { organizationId: "org-1", agentId: "a1", porAplicativo: true };

describe("avisaRascunhoPorAplicativo", () => {
  it("abre um aviso que leva ao agente, sem repetir; resolvido, avisa de novo", async () => {
    const b = banco();
    expect(await avisaRascunhoPorAplicativo(b.client, entrada)).toBe(true);
    expect(await avisaRascunhoPorAplicativo(b.client, entrada)).toBe(false);
    expect(b.avisos).toHaveLength(1);
    expect(b.avisos[0]).toMatchObject({ kind: "other", ref_kind: "ai_agent", ref_id: "a1", organization_id: "org-1" });
    expect(b.avisos[0]!.title).toContain("Sofia");
    b.avisos[0]!.status = "resolved";
    expect(await avisaRascunhoPorAplicativo(b.client, entrada)).toBe(true);
  });

  it("pela tela, ou com agente de outra empresa, não avisa", async () => {
    const b = banco();
    expect(await avisaRascunhoPorAplicativo(b.client, { ...entrada, porAplicativo: false })).toBe(false);
    expect(await avisaRascunhoPorAplicativo(b.client, { ...entrada, organizationId: "org-2" })).toBe(false);
    expect(b.avisos).toHaveLength(0);
  });

  it("banco fora do ar não lança: o rascunho já foi salvo", async () => {
    const quebrado = { from: () => { throw new Error("fora do ar"); } } as never;
    expect(await avisaRascunhoPorAplicativo(quebrado, entrada)).toBe(false);
  });
});
