/**
 * LEVA 3 — selo "IA" no histórico de ações (só com o redesign ligado).
 *
 * ai com lastro e system que manteve actor_agent_id mostram o selo (com o nome do
 * agente); humano e system sem agente, não. Redesign desligado: nada muda.
 */
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import { SeloDeIA } from "@/components/leads/SeloDeIA";
import { acaoDeIa } from "@/lib/leads/activity-vocabulary";
import { montarRelatorio, type RelatorioBruto } from "@/lib/reports/atividades";
import { ProvedorDoRedesign } from "@/lib/redesign/contexto";

afterEach(cleanup);

function ligado(filho: React.ReactNode) {
  return render(<ProvedorDoRedesign ligado>{filho}</ProvedorDoRedesign>);
}

describe("SeloDeIA", () => {
  it("ai com lastro: marca 'IA' na linha do autor (v49), nome só no aria-label — a linha já diz o nome", () => {
    ligado(<SeloDeIA actorKind="ai" agentId="a1" agentName="Sofia" />);
    const selo = screen.getByRole("img", { name: /Ação da IA: Sofia/ });
    expect(selo.textContent).toContain("IA");
    expect(selo.textContent).not.toContain("Sofia");
    expect(selo.getAttribute("data-selo-ia")).toBe("autor");
  });

  it("system com actor_agent_id (IA sem lastro): mostra o selo", () => {
    ligado(<SeloDeIA actorKind="system" agentId="a1" agentName="Sofia" />);
    expect(screen.getByRole("img", { name: /Sofia/ })).toBeTruthy();
  });

  it("agente sem nome conhecido: selo sem nome", () => {
    ligado(<SeloDeIA actorKind="ai" agentId="a1" agentName={null} />);
    expect(screen.getByRole("img", { name: "Ação da IA" })).toBeTruthy();
  });

  it("humano, contato, regra e system sem agente: sem selo", () => {
    for (const kind of ["user", "contact", "rule", "system", null]) {
      const { container, unmount } = ligado(<SeloDeIA actorKind={kind} agentId={null} />);
      expect(container.querySelector("[data-selo-ia]")).toBeNull();
      unmount();
    }
  });

  it("redesign desligado: sem selo nem para IA", () => {
    const { container } = render(<SeloDeIA actorKind="ai" agentId="a1" agentName="Sofia" />);
    expect(container.querySelector("[data-selo-ia]")).toBeNull();
  });
});

describe("acaoDeIa", () => {
  it("segue a regra: ai, ou system com agente", () => {
    expect(acaoDeIa("ai", null)).toBe(true);
    expect(acaoDeIa("system", "a1")).toBe(true);
    expect(acaoDeIa("system", null)).toBe(false);
    expect(acaoDeIa("user", "a1")).toBe(false);
  });
});

describe("relatório de Atividades", () => {
  it("leva tipo do ator e nome do agente por linha, inclusive system com agente", () => {
    const item = (id: string, actor_kind: string, agent_id: string | null) => ({
      id,
      type: "note",
      performed_at: "2026-12-01T10:00:00Z",
      actor_kind,
      user_id: null,
      agent_id,
      reason: null,
      lead_id: null,
      lead_title: null,
      contact_id: null,
      contact_display_name: null,
      contact_name: null,
      contact_phone: null,
    });
    const bruto: RelatorioBruto = {
      total: 3,
      by_actor: [],
      by_type: [],
      daily: [],
      items: [item("1", "ai", "a1"), item("2", "system", "a1"), item("3", "user", null)],
      items_truncated: false,
    };
    const r = montarRelatorio(bruto, {
      nomes: { usuarios: {}, agentes: { a1: "Sofia" } },
    } as unknown as Parameters<typeof montarRelatorio>[1]);
    expect(r.atividades.map((a) => [a.atorKind, a.agenteNome])).toEqual([
      ["ai", "Sofia"],
      ["system", "Sofia"],
      ["user", null],
    ]);
  });
});
