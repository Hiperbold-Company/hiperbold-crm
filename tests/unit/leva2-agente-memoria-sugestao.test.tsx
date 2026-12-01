/**
 * LEVA 2 — coluna "Agente" em Memória (B25) e Sugestões da IA (B28), só com o redesign ligado.
 *
 * Ligada: o nome do agente que o servidor mandou aparece; linha sem agente mostra "—".
 * Mais: `comAgenteDaMemoria` (a leitura acessória) filtra a organização, junta o nome, e uma falha de
 * leitura devolve as entradas intactas com agente nulo em vez de derrubar a lista.
 */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ProvedorDoRedesign } from "@/lib/redesign/contexto";

const apiGet = vi.hoisted(() => vi.fn());
vi.mock("@/lib/api/client", () => ({
  apiClient: { get: apiGet, patch: vi.fn(), post: vi.fn() },
}));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: vi.fn(), refresh: vi.fn() }),
  usePathname: () => "/app/ai/memory",
  useSearchParams: () => new URLSearchParams(""),
}));
vi.mock("@/hooks/auth/AuthProvider", () => ({ usePermission: () => true }));

import { OrgMemoryClient } from "@/app/app/ai/memory/_client";
import { ProposalsList } from "@/app/app/ai/proposals/_components/ProposalsList";
import { comAgenteDaMemoria } from "@/lib/ai/agente-da-linha";
import type { OrgMemoryState } from "@/hooks/ai/useOrgMemory";

function envolver(filho: ReactNode) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
  return render(
    <ProvedorDoRedesign ligado>
      <QueryClientProvider client={qc}>{filho}</QueryClientProvider>
    </ProvedorDoRedesign>,
  );
}

const linhaDe = (texto: string) => screen.getByText(texto).closest("tr") as HTMLElement;

afterEach(() => cleanup());

describe("Memória — coluna Agente", () => {
  const estado: OrgMemoryState = {
    document: null,
    versions: [],
    entries: [
      { id: "e1", title: "Sugerido pelo agente", body: "x", source: "agent", status: "proposed", created_at: "2026-11-02T10:00:00Z", valid_until: null, agent_id: "a1", agent_name: "Sofia" },
      { id: "e2", title: "Escrito por pessoa", body: "y", source: "manual", status: "active", created_at: "2026-11-01T10:00:00Z", valid_until: null, agent_id: null, agent_name: null },
    ],
  };

  it("mostra o agente dono e '—' quando não há", () => {
    envolver(<OrgMemoryClient initialState={estado} />);
    const cabecalhos = screen.getAllByRole("columnheader").map((c) => c.textContent);
    expect(cabecalhos).toContain("Agente");
    expect(within(linhaDe("Sugerido pelo agente")).getByText("Sofia")).toBeTruthy();
    expect(within(linhaDe("Escrito por pessoa")).getByText("—")).toBeTruthy();
  });
});

describe("Sugestões da IA — coluna Agente", () => {
  beforeEach(() => {
    apiGet.mockReset();
    apiGet.mockResolvedValue({
      data: {
        pending: [
          { lead_id: "l1", lead_title: "Maria", stage_name: null, contact_name: null, next_action: "Ligar amanhã", seq: 1, proposed_at: "2026-11-20T10:00:00Z", agent_name: "Sofia" },
        ],
        history: [
          { activity_id: "h1", lead_id: "l2", lead_title: "João", decision: "approve", next_action: "Mandar e-mail", decided_by: "Ana", decided_at: "2026-11-19T10:00:00Z", agent_name: null },
        ],
      },
    });
  });

  it("mostra o agente da sugestão e '—' na decisão sem agente", async () => {
    envolver(<ProposalsList canDecide />);
    await screen.findByText("Ligar amanhã");
    expect(screen.getAllByRole("columnheader").map((c) => c.textContent)).toContain("Agente");
    expect(within(linhaDe("Ligar amanhã")).getByText("Sofia")).toBeTruthy();
    expect(within(linhaDe("Mandar e-mail")).getByText("—")).toBeTruthy();
  });
});

describe("comAgenteDaMemoria", () => {
  const ORG = "org-1";
  type Q = { tabela: string; filtros: Array<[string, unknown]> };

  function banco(dados: Record<string, unknown[]>, falhaEm?: string) {
    const consultas: Q[] = [];
    const db = {
      from: (tabela: string) => {
        const q: Q = { tabela, filtros: [] };
        consultas.push(q);
        const chain: Record<string, unknown> = {
          select: () => chain,
          eq: (c: string, v: unknown) => (q.filtros.push([c, v]), chain),
          in: (c: string, v: unknown) => (q.filtros.push([c, v]), chain),
          not: () => chain,
          then: (ok: (r: unknown) => unknown) =>
            ok(falhaEm === tabela ? { data: null, error: new Error("boom") } : { data: dados[tabela] ?? [], error: null }),
        };
        return chain;
      },
    };
    return { db: db as never, consultas };
  }

  it("junta o nome do agente e filtra a organização nas duas tabelas", async () => {
    const { db, consultas } = banco({
      org_memory_entries: [{ id: "e1", agent_id: "a1" }],
      ai_agents: [{ id: "a1", name: "Sofia" }],
    });
    const r = await comAgenteDaMemoria(db, ORG, [{ id: "e1" }, { id: "e2" }]);
    expect(r).toEqual([
      { id: "e1", agent_id: "a1", agent_name: "Sofia" },
      { id: "e2", agent_id: null, agent_name: null },
    ]);
    for (const c of consultas) expect(c.filtros).toContainEqual(["organization_id", ORG]);
  });

  it("falha na leitura devolve as entradas sem agente, sem lançar", async () => {
    const { db } = banco({}, "org_memory_entries");
    const r = await comAgenteDaMemoria(db, ORG, [{ id: "e1" }]);
    expect(r).toEqual([{ id: "e1", agent_id: null, agent_name: null }]);
  });
});
