/**
 * Leva 2 — Alertas com Agente e Contato (migration 1031).
 *
 * Emissor grava agent_id/contact_id; o join de nomes só alcança a MESMA organização e tolera falha;
 * a tela mostra o nome (contato clicável) ou "—".
 */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ProvedorDoRedesign } from "@/lib/redesign/contexto";

const apiGet = vi.hoisted(() => vi.fn());
vi.mock("@/lib/api/client", () => ({ apiClient: { get: apiGet, patch: vi.fn(), post: vi.fn() } }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: vi.fn() }),
  usePathname: () => "/app/ai/inbox",
  useSearchParams: () => new URLSearchParams(""),
}));
vi.mock("@/hooks/auth/AuthProvider", () => ({ usePermission: () => true }));

import { AgentInboxList } from "@/app/app/ai/inbox/_components/AgentInboxList";
import { insertInboxItem } from "@/lib/agent-engine/db/repository";
import { anexarAgenteEContato } from "@/lib/ai/inbox-alvo";

const ORG = "22222222-2222-4222-8222-222222222222";
const OUTRA = "99999999-9999-4999-8999-999999999999";

afterEach(cleanup);

describe("emissor", () => {
  it("insertInboxItem grava agent_id e contact_id informados", async () => {
    const query = vi.fn(async () => ({ rows: [{ id: "x" }] }));
    await insertInboxItem({ query } as never, ORG, {
      kind: "other",
      title: "t",
      agentId: "agente-1",
      contactId: "contato-1",
    });
    const [sql, params] = query.mock.calls[0] as unknown as [string, unknown[]];
    expect(sql).toContain("agent_id, contact_id");
    expect(params.slice(-2)).toEqual(["agente-1", "contato-1"]);
  });

  it("sem agente/contato à mão grava nulos (o banco deriva do ref)", async () => {
    const query = vi.fn(async () => ({ rows: [{ id: "x" }] }));
    await insertInboxItem({ query } as never, ORG, { kind: "other", title: "t" });
    const [, params] = query.mock.calls[0] as unknown as [string, unknown[]];
    expect(params.slice(-2)).toEqual([null, null]);
  });
});

describe("nomes na rota (anexarAgenteEContato)", () => {
  function fake(linhas: Record<string, Array<Record<string, unknown>>>, falha = false) {
    return {
      from: (tabela: string) => {
        let org: unknown;
        let ids: string[] = [];
        const chain = {
          select: () => chain,
          eq: (_c: string, v: unknown) => ((org = v), chain),
          in: (_c: string, v: string[]) => ((ids = v), chain),
          then: (resolve: (r: unknown) => unknown) =>
            resolve(
              falha
                ? { data: null, error: { message: "boom" } }
                : {
                    data: (linhas[tabela] ?? []).filter((l) => l.organization_id === org && ids.includes(l.id as string)),
                    error: null,
                  },
            ),
        };
        return chain;
      },
    } as never;
  }
  const base = [{ id: "a1", agent_id: "ag1", contact_id: "c1" }, { id: "a2" }, { id: "a3", contact_id: "c-outra" }];

  it("devolve nomes só da mesma organização; ausente vira null", async () => {
    const out = await anexarAgenteEContato(
      fake({
        ai_agents: [{ id: "ag1", organization_id: ORG, name: "Luna" }],
        contacts: [
          { id: "c1", organization_id: ORG, name: "Ana", display_name: null },
          { id: "c-outra", organization_id: OUTRA, name: "Intruso", display_name: null },
        ],
      }),
      ORG,
      base,
    );
    expect(out[0]).toMatchObject({ agent_name: "Luna", contact_name: "Ana" });
    expect(out[1]).toMatchObject({ agent_id: null, contact_id: null, agent_name: null, contact_name: null });
    expect(out[2]!.contact_name).toBeNull();
  });

  it("falha na leitura não derruba: itens seguem sem nome", async () => {
    const out = await anexarAgenteEContato(fake({}, true), ORG, base);
    expect(out).toHaveLength(3);
    expect(out[0]!.agent_name).toBeNull();
  });
});

describe("tela", () => {
  const item = {
    id: "a1",
    kind: "other",
    severity: "warn",
    title: "Conexão caiu",
    body: null,
    ref_kind: null,
    ref_id: null,
    status: "open",
    created_at: new Date().toISOString(),
    destination: { estado: "indisponivel", orientacao: null },
  };
  beforeEach(() => apiGet.mockReset());

  function montar() {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
    render(
      <ProvedorDoRedesign ligado>
        <QueryClientProvider client={qc}>
          <AgentInboxList canResolve />
        </QueryClientProvider>
      </ProvedorDoRedesign>,
    );
  }

  it("mostra agente e contato (link para a ficha)", async () => {
    apiGet.mockResolvedValue({
      data: {
        items: [{ ...item, agent_id: "ag1", agent_name: "Luna", contact_id: "c1", contact_name: "Ana" }],
        open_count: 1,
        oldest_open_at: item.created_at,
      },
    });
    montar();
    await screen.findByText("Conexão caiu");
    expect(screen.getByText("Luna")).toBeTruthy();
    const link = screen.getByText("Ana").closest("a");
    expect(link?.getAttribute("href")).toBe("/app/contacts/c1");
  });

  it("nulo vira traço nas duas colunas", async () => {
    apiGet.mockResolvedValue({
      data: { items: [{ ...item, agent_id: null, agent_name: null, contact_id: null, contact_name: null }], open_count: 1 },
    });
    montar();
    await screen.findByText("Conexão caiu");
    expect(screen.getByTestId("inbox-agente").textContent).toBe("—");
    expect(screen.getByTestId("inbox-contato").textContent?.trim()).toBe("—");
  });
});
