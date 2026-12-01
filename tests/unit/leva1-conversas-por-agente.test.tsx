/**
 * LEVA 1 — "conversas atendidas no mês" por agente.
 *
 * O cliente falso abaixo EXECUTA os filtros de verdade (eq, in, not, gte, range) sobre linhas em
 * memória: se o helper esquecer o filtro de organização, de mês ou de teste, a contagem muda.
 */
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock("@/hooks/i18n/useT", () => ({ useT: () => (s: string) => s }));
vi.mock("@/app/app/ai/agents/_actions", () => ({
  pauseAgentAction: vi.fn(),
  unpauseAgentAction: vi.fn(),
  archiveAgentAction: vi.fn(),
  duplicateAgentAction: vi.fn(),
}));

import { AgentCardRd } from "@/app/app/ai/agents/_components/AgentCardRd";
import { comConversasNoMes, contarConversasNoMesPorAgente } from "@/lib/ai/agents/conversas-no-mes";
import type { AgentRow } from "@/hooks/ai/useAgent";

type Linha = Record<string, unknown>;

function clienteFalso(tabelas: Record<string, Linha[]>) {
  return {
    from(nome: string) {
      let linhas = [...(tabelas[nome] ?? [])];
      let ini = 0;
      let fim = Infinity;
      const q: Record<string, unknown> = {
        select: () => q,
        eq: (c: string, v: unknown) => ((linhas = linhas.filter((l) => l[c] === v)), q),
        in: (c: string, vs: unknown[]) => ((linhas = linhas.filter((l) => vs.includes(l[c]))), q),
        not: (c: string, _op: string, v: unknown) => ((linhas = linhas.filter((l) => l[c] !== v)), q),
        gte: (c: string, v: string) => ((linhas = linhas.filter((l) => String(l[c]) >= v)), q),
        order: () => q,
        range: (a: number, b: number) => ((ini = a), (fim = b), q),
        maybeSingle: async () => ({ data: linhas[0] ?? null, error: null }),
        then: (res: (v: unknown) => unknown) => res({ data: linhas.slice(ini, fim + 1), error: null }),
      };
      return q;
    },
  } as never;
}

const ORG = "org-1";
const AGORA = new Date("2026-12-15T15:00:00Z");
const run = (agent_id: string, conversation_id: string | null, started_at: string, extra: Linha = {}) => ({
  id: Math.random().toString(36),
  organization_id: ORG,
  agent_id,
  conversation_id,
  started_at,
  is_dry_run: false,
  ...extra,
});

function banco(runs: Linha[]) {
  return clienteFalso({ organizations: [{ id: ORG, timezone: "America/Sao_Paulo" }], ai_agent_runs: runs });
}

afterEach(cleanup);

describe("contarConversasNoMesPorAgente", () => {
  it("conta conversas distintas: 2 execuções na mesma conversa = 1", async () => {
    const r = await contarConversasNoMesPorAgente(
      banco([
        run("a1", "c1", "2026-12-02T10:00:00Z"),
        run("a1", "c1", "2026-12-03T10:00:00Z"),
        run("a1", "c2", "2026-12-04T10:00:00Z"),
      ]),
      ORG,
      ["a1"],
      AGORA,
    );
    expect(r?.get("a1")).toBe(2);
  });

  it("ignora execuções do mês anterior", async () => {
    const r = await contarConversasNoMesPorAgente(
      banco([run("a1", "c1", "2026-11-20T10:00:00Z"), run("a1", "c2", "2026-12-05T10:00:00Z")]),
      ORG,
      ["a1"],
      AGORA,
    );
    expect(r?.get("a1")).toBe(1);
  });

  it("ignora execuções de outra organização", async () => {
    const r = await contarConversasNoMesPorAgente(
      banco([
        run("a1", "c1", "2026-12-05T10:00:00Z", { organization_id: "org-2" }),
        run("a1", "c2", "2026-12-05T10:00:00Z"),
      ]),
      ORG,
      ["a1"],
      AGORA,
    );
    expect(r?.get("a1")).toBe(1);
  });

  it("agente sem execuções fica com 0; teste (dry run) e execução sem conversa não contam", async () => {
    const r = await contarConversasNoMesPorAgente(
      banco([
        run("a1", "c1", "2026-12-05T10:00:00Z"),
        run("a2", "c9", "2026-12-05T10:00:00Z", { is_dry_run: true }),
        run("a2", null, "2026-12-05T10:00:00Z"),
      ]),
      ORG,
      ["a1", "a2", "a3"],
      AGORA,
    );
    expect(r?.get("a2")).toBe(0);
    expect(r?.get("a3")).toBe(0);
  });

  it("o mês vira no fuso da organização, não em UTC", async () => {
    // 01/12 01:00 UTC ainda é 30/11 em São Paulo: fica fora do mês de dezembro.
    const r = await contarConversasNoMesPorAgente(
      banco([run("a1", "c1", "2026-12-01T01:00:00Z"), run("a1", "c2", "2026-12-01T04:00:00Z")]),
      ORG,
      ["a1"],
      AGORA,
    );
    expect(r?.get("a1")).toBe(1);
  });

  it("comConversasNoMes anexa o número a cada agente", async () => {
    const lista = await comConversasNoMes(banco([run("a1", "c1", "2026-12-05T10:00:00Z")]), ORG, [
      { id: "a1" },
      { id: "a2" },
    ]);
    expect(lista.map((a) => a.conversas_no_mes)).toEqual([1, 0]);
  });
});

describe("cartão do agente", () => {
  const agente = {
    id: "a-1",
    organization_id: ORG,
    name: "Vendas",
    description: null,
    model: "m",
    system_prompt: "",
    is_active: true,
    is_default: false,
    config: {},
    guardrails: null,
    active_kb_version_id: null,
    published_version_id: "v1",
    paused_at: null,
    archived_at: null,
    created_at: "2026-11-01T00:00:00Z",
    updated_at: "2026-11-01T00:00:00Z",
  } as unknown as AgentRow;

  it("mostra o número, inclusive 0", () => {
    render(<AgentCardRd agent={{ ...agente, conversas_no_mes: 0 }} canWrite={false} />);
    expect(screen.getByText("conversas atendidas no mês").parentElement?.textContent).toContain("0");
  });

  it("sem o dado, a linha some", () => {
    render(<AgentCardRd agent={{ ...agente, conversas_no_mes: null }} canWrite={false} />);
    expect(screen.queryByText("conversas atendidas no mês")).toBeNull();
  });
});
