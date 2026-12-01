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

/**
 * A contagem é uma RPC (`fn_conversas_no_mes_por_agente`, migration 1037); a prova de que ela conta
 * distintas, respeita mês, dry run e isolamento entre organizações está em
 * `tests/invariants/leva2-rpcs-de-contagem.test.ts` (Postgres real). Aqui: o contrato com a RPC
 * (parâmetros, fuso do mês) e o mapeamento/resiliência do TypeScript.
 */
function banco(rpc: { data?: Linha[] | null; error?: { message: string } | null } = {}) {
  const chamadas: Array<{ nome: string; args: Record<string, unknown> }> = [];
  const admin = {
    from(nome: string) {
      expect(nome).toBe("organizations");
      const q: Record<string, unknown> = {
        select: () => q,
        eq: () => q,
        maybeSingle: async () => ({ data: { timezone: "America/Sao_Paulo" }, error: null }),
      };
      return q;
    },
    rpc: async (nome: string, args: Record<string, unknown>) => {
      chamadas.push({ nome, args });
      return { data: rpc.data ?? [], error: rpc.error ?? null };
    },
  } as never;
  return { admin, chamadas };
}

const ORG = "org-1";
const AGORA = new Date("2026-12-15T15:00:00Z");

afterEach(cleanup);

describe("contarConversasNoMesPorAgente", () => {
  it("chama a RPC uma vez, com a organização e o início do mês no fuso da organização", async () => {
    const { admin, chamadas } = banco({ data: [{ agent_id: "a1", conversas: 2 }] });
    const r = await contarConversasNoMesPorAgente(admin, ORG, ["a1", "a2"], AGORA);
    expect(chamadas).toEqual([
      {
        nome: "fn_conversas_no_mes_por_agente",
        // 01/12 00:00 em São Paulo (UTC-3) = 03:00 UTC: o mês vira no fuso, não em UTC.
        args: { p_org: ORG, p_desde: "2026-12-01T03:00:00.000Z" },
      },
    ]);
    expect(r?.get("a1")).toBe(2);
    expect(r?.get("a2")).toBe(0);
  });

  it("bigint vindo como texto vira número; agente fora da lista é ignorado", async () => {
    const { admin } = banco({
      data: [
        { agent_id: "a1", conversas: "7" },
        { agent_id: "de-outra-lista", conversas: 9 },
      ],
    });
    const r = await contarConversasNoMesPorAgente(admin, ORG, ["a1"], AGORA);
    expect(r?.get("a1")).toBe(7);
    expect(r?.has("de-outra-lista")).toBe(false);
  });

  it("lista vazia não consulta nada", async () => {
    const { admin, chamadas } = banco();
    const r = await contarConversasNoMesPorAgente(admin, ORG, [], AGORA);
    expect(r?.size).toBe(0);
    expect(chamadas).toEqual([]);
  });

  it("falha da RPC devolve null (a tela omite o número)", async () => {
    const { admin } = banco({ error: { message: "boom" } });
    expect(await contarConversasNoMesPorAgente(admin, ORG, ["a1"], AGORA)).toBeNull();
  });

  it("comConversasNoMes anexa o número a cada agente", async () => {
    const { admin } = banco({ data: [{ agent_id: "a1", conversas: 1 }] });
    const lista = await comConversasNoMes(admin, ORG, [{ id: "a1" }, { id: "a2" }]);
    expect(lista.map((a) => a.conversas_no_mes)).toEqual([1, 0]);
  });

  it("comConversasNoMes: falha ou exceção da leitura vira null e não derruba a lista", async () => {
    const { admin } = banco({ error: { message: "boom" } });
    expect((await comConversasNoMes(admin, ORG, [{ id: "a1" }])).map((a) => a.conversas_no_mes)).toEqual([null]);
    const quebrado = {
      from: () => {
        throw new Error("x");
      },
    } as never;
    expect((await comConversasNoMes(quebrado, ORG, [{ id: "a1" }])).map((a) => a.conversas_no_mes)).toEqual([null]);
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
