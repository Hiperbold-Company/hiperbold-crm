/**
 * Planos de tarefa: colunas Funil, Rodando em e Status (novo visual).
 *
 * Prova:
 *   - leitura tolerante: plano antigo (sem `ativo`/`pipeline_id`) lê como ligado e de todos os funis;
 *   - `planoServeAoNegocio`: desligado some; com funil só serve ao negócio daquele funil;
 *   - GET devolve `rodando_em` e, se a contagem falhar, a lista segue com `rodando_em: null`;
 *   - PATCH audita (com o que mudou), recusa funil de outra organização e não escreve;
 *   - a tela mostra as três colunas e a chave grava `ativo` pelo PATCH com a lista inteira.
 *
 * A regra SQL de "rodando em" (negócio aberto + tarefa do plano pendente) é provada contra
 * Postgres em `tests/invariants/planos-de-tarefa-colunas-pg.test.ts`.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { aplicarSetting, type ChamadaDoSetting } from "@/tests/helpers/setting-da-organizacao";

vi.mock("@/lib/auth/require-role", () => ({ requireRole: vi.fn() }));
vi.mock("@/lib/impersonate/support", () => ({ requireSupportWrite: vi.fn(async () => null) }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: vi.fn() }));
vi.mock("@/lib/audit", () => ({ audit: vi.fn(async () => undefined) }));
vi.mock("@/lib/db", () => ({ portaDaAplicacao: vi.fn() }));
vi.mock("@/lib/api/client", () => ({
  apiClient: { get: vi.fn(), post: vi.fn(), patch: vi.fn(), put: vi.fn(), del: vi.fn() },
}));
vi.mock("@/hooks/inbox/useAssignableMembers", () => ({
  useAssignableMembers: () => ({ data: [] }),
}));
vi.mock("@/lib/redesign/contexto", () => ({ useRedesign: () => true }));

import { lePlanosDoSettings, planoServeAoNegocio } from "@/lib/tarefas/plano";
import { PlanosDeTarefa } from "@/app/app/tasks/planos/_client";

const { requireRole } = await import("@/lib/auth/require-role");
const { createAdminClient } = await import("@/lib/supabase/admin");
const { audit } = await import("@/lib/audit");
const { portaDaAplicacao } = await import("@/lib/db");
const { apiClient } = await import("@/lib/api/client");
const { GET, PATCH } = await import("@/app/api/v1/settings/task-plans/route");

const ORG = "aaaaaaaa-0000-4000-8000-00000000000a";
const USER = "99999999-0000-4000-8000-000000000009";
const FUNIL = "11111111-1111-4111-8111-111111111111";
const FUNIL_ALHEIO = "22222222-2222-4222-8222-222222222222";

const PASSO = {
  ordem: 1,
  titulo: "Ligar",
  vence_em_dias: 2,
  prioridade: "medium",
  atribuir_a: "dono_do_lead",
};
const ANTIGO = { id: "antigo", nome: "Antigo", descricao: null, passos: [PASSO] };

describe("leitura tolerante e oferta ao negócio", () => {
  it("plano antigo, sem os campos novos, lê como ligado e de todos os funis", () => {
    const [p] = lePlanosDoSettings({ task_plans: [ANTIGO] });
    expect(p).toMatchObject({ id: "antigo", ativo: true, pipeline_id: null });
    expect(planoServeAoNegocio(p!, FUNIL)).toBe(true);
    expect(planoServeAoNegocio(p!, null)).toBe(true);
  });

  it("lê os campos novos quando existem", () => {
    const [p] = lePlanosDoSettings({
      task_plans: [{ ...ANTIGO, ativo: false, pipeline_id: FUNIL }],
    });
    expect(p).toMatchObject({ ativo: false, pipeline_id: FUNIL });
  });

  it("desligar esconde da aplicação, mesmo no funil certo", () => {
    expect(planoServeAoNegocio({ ativo: false, pipeline_id: null }, FUNIL)).toBe(false);
    expect(planoServeAoNegocio({ ativo: false, pipeline_id: FUNIL }, FUNIL)).toBe(false);
  });

  it("plano com funil só serve ao negócio daquele funil", () => {
    expect(planoServeAoNegocio({ ativo: true, pipeline_id: FUNIL }, FUNIL)).toBe(true);
    expect(planoServeAoNegocio({ ativo: true, pipeline_id: FUNIL }, FUNIL_ALHEIO)).toBe(false);
    expect(planoServeAoNegocio({ ativo: true, pipeline_id: FUNIL }, null)).toBe(false);
  });

  it("pipeline_id que não é uuid derruba só o plano torto", () => {
    const lidos = lePlanosDoSettings({
      task_plans: [{ ...ANTIGO, id: "torto", pipeline_id: "nao-uuid" }, ANTIGO],
    });
    expect(lidos.map((p) => p.id)).toEqual(["antigo"]);
  });
});

const escritas: Array<Record<string, unknown>> = [];

function adminCom(settings: unknown, funisDoTenant: string[] = []) {
  return {
    // D-132: a rota grava só a chave `task_plans` pela função do banco; o
    // registro guarda o settings como o banco o deixaria.
    rpc: async (_nome: string, args: ChamadaDoSetting) => {
      escritas.push({ settings: aplicarSetting((settings ?? {}) as Record<string, unknown>, args.p_caminho, args.p_valor) });
      return { data: 1, error: null };
    },
    from(tabela: string) {
      if (tabela === "crm_pipelines") {
        return {
          select: () => ({
            eq: () => ({
              in: async (_c: string, ids: string[]) => ({
                data: ids.filter((id) => funisDoTenant.includes(id)).map((id) => ({ id })),
                error: null,
              }),
            }),
          }),
        };
      }
      return {
        select: () => ({
          eq: () => ({ maybeSingle: async () => ({ data: { settings }, error: null }) }),
        }),
        update: (payload: Record<string, unknown>) => ({
          eq: async () => {
            escritas.push(payload);
            return { error: null };
          },
        }),
      };
    },
  };
}

function patch(planos: unknown): NextRequest {
  return new NextRequest("http://localhost/api/v1/settings/task-plans", {
    method: "PATCH",
    body: JSON.stringify({ planos }),
  });
}

beforeEach(() => {
  escritas.length = 0;
  vi.mocked(audit).mockClear();
  vi.mocked(requireRole).mockReset();
  vi.mocked(requireRole).mockResolvedValue({
    ok: true,
    org: { orgId: ORG },
    user: { id: USER, idioma: "pt-BR" },
  } as never);
  vi.mocked(createAdminClient).mockReset();
  vi.mocked(portaDaAplicacao).mockReset();
});
afterEach(() => cleanup());

describe("rota settings/task-plans", () => {
  it("GET devolve os planos e o mapa rodando_em da organização da sessão", async () => {
    vi.mocked(createAdminClient).mockReturnValue(adminCom({ task_plans: [ANTIGO] }) as never);
    const consultas: unknown[][] = [];
    vi.mocked(portaDaAplicacao).mockReturnValue({
      query: async (_sql: string, params: unknown[]) => {
        consultas.push(params);
        return [{ plano_id: "antigo", n: "3" }];
      },
      queryOne: async () => null,
    } as never);

    const corpo = (await (await GET()).json()) as {
      data: { planos: Array<{ ativo: boolean }>; rodando_em: Record<string, number> };
    };

    expect(corpo.data.planos[0]?.ativo).toBe(true);
    expect(corpo.data.rodando_em).toEqual({ antigo: 3 });
    expect(consultas[0]).toEqual([ORG]);
  });

  it("GET segue com a lista quando a contagem falha (rodando_em: null)", async () => {
    vi.mocked(createAdminClient).mockReturnValue(adminCom({ task_plans: [ANTIGO] }) as never);
    vi.mocked(portaDaAplicacao).mockReturnValue({
      query: async () => {
        throw new Error("banco fora");
      },
      queryOne: async () => null,
    } as never);

    const res = await GET();
    const corpo = (await res.json()) as { data: { planos: unknown[]; rodando_em: unknown } };
    expect(res.status).toBe(200);
    expect(corpo.data.planos).toHaveLength(1);
    expect(corpo.data.rodando_em).toBeNull();
  });

  it("PATCH grava ativo e funil, e audita o que mudou", async () => {
    vi.mocked(createAdminClient).mockReturnValue(
      adminCom({ task_plans: [] }, [FUNIL]) as never,
    );

    const res = await PATCH(
      patch([
        { ...ANTIGO, ativo: false, pipeline_id: FUNIL },
        { ...ANTIGO, id: "outro" },
      ]),
    );

    expect(res.status).toBe(200);
    expect(escritas).toHaveLength(1);
    const gravados = (escritas[0] as { settings: { task_plans: Array<Record<string, unknown>> } })
      .settings.task_plans;
    expect(gravados[0]).toMatchObject({ ativo: false, pipeline_id: FUNIL });
    expect(audit).toHaveBeenCalledTimes(1);
    expect(vi.mocked(audit).mock.calls[0]?.[0]).toMatchObject({
      action: "task_plans.settings_updated",
      organizationId: ORG,
      metadata: { planos: 2, desligados: 1, por_funil: 1 },
    });
  });

  it("PATCH recusa funil de outra organização e não escreve nem audita", async () => {
    vi.mocked(createAdminClient).mockReturnValue(adminCom({ task_plans: [] }, []) as never);

    const res = await PATCH(patch([{ ...ANTIGO, pipeline_id: FUNIL_ALHEIO }]));

    expect(res.status).toBe(422);
    expect(escritas).toHaveLength(0);
    expect(audit).not.toHaveBeenCalled();
  });

  it("PATCH aceita plano antigo (sem os campos novos) sem acrescentar nada ao que grava", async () => {
    vi.mocked(createAdminClient).mockReturnValue(adminCom({ task_plans: [] }) as never);
    const res = await PATCH(patch([ANTIGO]));
    expect(res.status).toBe(200);
    const gravados = (escritas[0] as { settings: { task_plans: Array<Record<string, unknown>> } })
      .settings.task_plans;
    expect(gravados[0]).not.toHaveProperty("ativo");
    expect(gravados[0]).not.toHaveProperty("pipeline_id");
  });
});

describe("tela Planos de tarefa (novo visual)", () => {
  const planos = [
    { ...ANTIGO, pipeline_id: null, ativo: true },
    { ...ANTIGO, id: "do-funil", nome: "Do funil", pipeline_id: FUNIL, ativo: false },
  ];

  function montar() {
    const cliente = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    return render(
      <QueryClientProvider client={cliente}>
        <PlanosDeTarefa />
      </QueryClientProvider>,
    );
  }

  beforeEach(() => {
    vi.mocked(apiClient.get).mockReset();
    vi.mocked(apiClient.patch).mockReset();
    vi.mocked(apiClient.patch).mockResolvedValue({ data: { planos: [] } } as never);
    vi.mocked(apiClient.get).mockImplementation((async (url: string) => {
      if (url.includes("pipelines")) return { data: [{ id: FUNIL, name: "Vendas" }] };
      return { data: { planos, rodando_em: { antigo: 7 } } };
    }) as never);
  });

  it("mostra Funil (nome ou Todos os funis), Rodando em e Status", async () => {
    montar();
    await screen.findByText("Do funil");

    expect(screen.getByText("Funil")).toBeTruthy();
    expect(screen.getByText("Rodando em")).toBeTruthy();
    expect(screen.getByText("Status")).toBeTruthy();
    expect(screen.getByText("Vendas")).toBeTruthy();
    expect(screen.getByText("Todos os funis")).toBeTruthy();
    expect(screen.getByText("7")).toBeTruthy();
    expect(screen.getByText("Ligado")).toBeTruthy();
    expect(screen.getByText("Desligado")).toBeTruthy();
  });

  it("a chave grava `ativo` pelo PATCH com a lista INTEIRA", async () => {
    montar();
    await screen.findByText("Do funil");

    fireEvent.click(screen.getByRole("switch", { name: /Plano ligado: Do funil/ }));

    await waitFor(() => expect(apiClient.patch).toHaveBeenCalledTimes(1));
    const [url, corpo] = vi.mocked(apiClient.patch).mock.calls[0] as [
      string,
      { planos: Array<{ id: string; ativo: boolean }> },
    ];
    expect(url).toBe("/api/v1/settings/task-plans");
    expect(corpo.planos.map((p) => [p.id, p.ativo])).toEqual([
      ["antigo", true],
      ["do-funil", true],
    ]);
  });

  it("sem a contagem do servidor (rodando_em null) a coluna mostra — e não 0", async () => {
    vi.mocked(apiClient.get).mockImplementation((async (url: string) => {
      if (url.includes("pipelines")) return { data: [] };
      return { data: { planos, rodando_em: null } };
    }) as never);
    montar();
    await screen.findByText("Do funil");
    expect(screen.queryByText("7")).toBeNull();
    expect(screen.getAllByText("—").length).toBeGreaterThanOrEqual(2);
  });
});
