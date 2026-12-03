/**
 * Leva 2 — Ferramentas externas (MCP): lista agrupada por servidor, coluna
 * Agentes e coluna Última chamada (B22, B23, B24).
 *
 * `anexarUso` roda contra um dublê de banco que APLICA os filtros (org,
 * arquivado, versão publicada, janela, contenção do tool_name); a tela roda
 * com o redesign ligado.
 */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/api/client", () => ({ apiClient: { get: vi.fn(), patch: vi.fn(), post: vi.fn() } }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: vi.fn() }),
  usePathname: () => "/app/ai/mcp",
  useSearchParams: () => new URLSearchParams(""),
}));
vi.mock("@/hooks/auth/AuthProvider", () => ({ usePermission: () => true }));

import { McpClient } from "@/app/app/ai/mcp/_client";
import { anexarUso } from "@/lib/ai/mcp-externo/uso";
import type { ConexaoPublica, FerramentaEmCache } from "@/lib/ai/mcp-externo/tipos";
import { ProvedorDoRedesign } from "@/lib/redesign/contexto";
import type { SupabaseClient } from "@supabase/supabase-js";

afterEach(cleanup);

const ORG = "org-1";

function ferramenta(nome: string, apelido: string, extra: Partial<FerramentaEmCache> = {}): FerramentaEmCache {
  return {
    nome,
    descricao: "",
    input_schema: {},
    somente_leitura: true,
    id: `mcp_${apelido}__${nome}`,
    recusada: null,
    somente_leitura_confirmado: true,
    ...extra,
  };
}

function conexao(id: string, apelido: string, ferramentas: FerramentaEmCache[]): ConexaoPublica {
  return {
    id,
    apelido,
    nome: `Servidor ${apelido}`,
    url: `https://${apelido}.exemplo.com/…`,
    tem_cabecalho: true,
    cabecalho_nome: "Authorization",
    ativa: true,
    ferramentas,
    ferramentas_atualizadas_em: null,
    ultimo_erro: null,
    atualizada_em: "2026-11-20T10:00:00Z",
  };
}

type Linha = Record<string, unknown>;
type Passos = Array<{ tool_calls: Array<{ tool_name: string }> }>;

/** Dublê encadeável que aplica de verdade os filtros usados por `anexarUso`. */
function bancoDeTeste(tabelas: Record<string, Linha[]>, falharEm?: string) {
  return {
    rpc(nome: string, args: { p_org: string; p_desde: string }) {
      if (nome !== "fn_ultima_chamada_por_ferramenta") throw new Error(`rpc inesperada ${nome}`);
      if (falharEm === "ai_agent_runs") return Promise.resolve({ data: null, error: { message: "boom" } });
      const por = new Map<string, string>();
      for (const r of tabelas.ai_agent_runs ?? []) {
        if (r.organization_id !== args.p_org || r.is_dry_run || String(r.started_at) < args.p_desde) continue;
        for (const p of r.tool_calls as Passos)
          for (const c of p.tool_calls) {
            if (!c.tool_name.startsWith("mcp_")) continue;
            const atual = por.get(c.tool_name);
            if (!atual || String(r.started_at) > atual) por.set(c.tool_name, String(r.started_at));
          }
      }
      return Promise.resolve({
        data: [...por].map(([tool_name, ultima]) => ({ tool_name, ultima })),
        error: null,
      });
    },
    from(tabela: string) {
      let linhas = [...(tabelas[tabela] ?? [])];
      let limite = Infinity;
      const q: Record<string, unknown> = {};
      const encadear = (fn: (l: Linha[]) => Linha[]) => {
        linhas = fn(linhas);
        return q;
      };
      Object.assign(q, {
        select: () => q,
        eq: (c: string, v: unknown) => encadear((l) => l.filter((r) => r[c] === v)),
        is: (c: string, v: unknown) => encadear((l) => l.filter((r) => (r[c] ?? null) === v)),
        not: (c: string) => encadear((l) => l.filter((r) => r[c] != null)),
        in: (c: string, vs: unknown[]) => encadear((l) => l.filter((r) => vs.includes(r[c]))),
        gte: (c: string, v: string) => encadear((l) => l.filter((r) => String(r[c]) >= v)),
        contains: (c: string, v: Passos) =>
          encadear((l) =>
            l.filter((r) =>
              (r[c] as Passos).some((p) => p.tool_calls.some((t) => t.tool_name === v[0]!.tool_calls[0]!.tool_name)),
            ),
          ),
        order: (c: string, o: { ascending: boolean }) =>
          encadear((l) => [...l].sort((a, b) => (String(a[c]) < String(b[c]) ? 1 : -1) * (o.ascending ? -1 : 1))),
        limit: (n: number) => {
          limite = n;
          return q;
        },
        then: (res: (v: unknown) => unknown) =>
          res(
            falharEm === tabela
              ? { data: null, error: { message: "boom" } }
              : { data: linhas.slice(0, limite), error: null },
          ),
      });
      return q;
    },
  } as unknown as SupabaseClient;
}

const agora = Date.now();
const iso = (diasAtras: number) => new Date(agora - diasAtras * 86_400_000).toISOString();
const passo = (nome: string): Passos => [{ tool_calls: [{ tool_name: nome }] }];

const tabelas = () => ({
  ai_agents: [
    { id: "a1", organization_id: ORG, name: "Atendente", published_version_id: "v1", archived_at: null },
    { id: "a2", organization_id: ORG, name: "Arquivado", published_version_id: "v2", archived_at: iso(1) },
    { id: "a3", organization_id: ORG, name: "Rascunho", published_version_id: null, archived_at: null },
    { id: "a4", organization_id: "outra-org", name: "Alheio", published_version_id: "v4", archived_at: null },
  ],
  ai_agent_versions: [
    { id: "v1", organization_id: ORG, tool_ids: ["mcp_estq__buscar"], operator_tool_ids: [] },
    { id: "v2", organization_id: ORG, tool_ids: ["mcp_estq__buscar"], operator_tool_ids: [] },
    { id: "v4", organization_id: "outra-org", tool_ids: ["mcp_estq__buscar"], operator_tool_ids: [] },
  ],
  ai_agent_runs: [
    { organization_id: ORG, is_dry_run: false, started_at: iso(10), tool_calls: passo("mcp_estq__buscar") },
    { organization_id: ORG, is_dry_run: false, started_at: iso(2), tool_calls: passo("mcp_estq__buscar") },
    { organization_id: ORG, is_dry_run: true, started_at: iso(0), tool_calls: passo("mcp_estq__buscar") },
    { organization_id: "outra-org", is_dry_run: false, started_at: iso(1), tool_calls: passo("mcp_estq__buscar") },
    { organization_id: ORG, is_dry_run: false, started_at: iso(200), tool_calls: passo("mcp_estq__listar") },
  ],
});

describe("anexarUso", () => {
  const entrada = () => [conexao("c1", "estq", [ferramenta("buscar", "estq"), ferramenta("listar", "estq")])];

  it("agentes: só versão publicada, não arquivado, da organização; chamada: a mais recente real da org dentro de 90 dias", async () => {
    const [c] = await anexarUso(bancoDeTeste(tabelas()), ORG, entrada());
    const [buscar, listar] = c!.ferramentas;
    expect(buscar!.agentes).toEqual([{ id: "a1", nome: "Atendente" }]);
    // a de 2 dias atrás: nem a de 10, nem a de teste (hoje), nem a de outra org (1 dia).
    const t = new Date(buscar!.ultima_chamada!).getTime();
    expect(t).toBeGreaterThan(agora - 3 * 86_400_000);
    expect(t).toBeLessThan(agora - 1 * 86_400_000);
    // fora da janela de 90 dias e sem agente: vazio, não erro.
    expect(listar!.agentes).toEqual([]);
    expect(listar!.ultima_chamada).toBeNull();
  });

  it("falha na consulta de agentes vira null sem derrubar a lista", async () => {
    const [c] = await anexarUso(bancoDeTeste(tabelas(), "ai_agents"), ORG, entrada());
    expect(c!.ferramentas[0]!.agentes).toBeNull();
    expect(c!.ferramentas[0]!.ultima_chamada).not.toBeNull();
  });

  it("uma única consulta de última chamada, para qualquer número de ferramentas", async () => {
    const banco = bancoDeTeste(tabelas());
    const rpc = vi.spyOn(banco as unknown as { rpc: () => unknown }, "rpc");
    const muitas = Array.from({ length: 120 }, (_, i) => ferramenta(`f${i}`, "estq"));
    await anexarUso(banco, ORG, [conexao("c1", "estq", muitas)]);
    expect(rpc).toHaveBeenCalledTimes(1);
  });

  it("falha na consulta de execuções vira null sem derrubar a lista", async () => {
    const [c] = await anexarUso(bancoDeTeste(tabelas(), "ai_agent_runs"), ORG, entrada());
    expect(c!.ferramentas[0]!.ultima_chamada).toBeNull();
    expect(c!.ferramentas[0]!.agentes).toEqual([{ id: "a1", nome: "Atendente" }]);
  });
});

describe("tela ligada", () => {
  function montar(dados: ConexaoPublica[]) {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
    return render(
      <ProvedorDoRedesign ligado>
        <QueryClientProvider client={qc}>
          <McpClient initialData={dados} canWrite />
        </QueryClientProvider>
      </ProvedorDoRedesign>,
    );
  }

  it("servidor seguido das suas ferramentas, com Agentes e Última chamada; sem dado mostra —", () => {
    montar([
      conexao("c1", "estq", [
        ferramenta("buscar", "estq", {
          agentes: [{ id: "a1", nome: "Atendente" }],
          ultima_chamada: "2026-11-20T15:00:00Z",
        }),
        ferramenta("listar", "estq", { agentes: null, ultima_chamada: null }),
      ]),
      conexao("c2", "fin", [ferramenta("boleto", "fin")]),
    ]);
    expect(screen.getAllByRole("columnheader").map((c) => c.textContent)).toEqual([
      "Ferramenta",
      "Endereço",
      "Agentes",
      "Última chamada",
      "Status",
    ]);
    const linhas = screen.getAllByRole("row").slice(1);
    expect(linhas).toHaveLength(5);
    expect(linhas[0]!.textContent).toContain("Servidor estq");
    expect(linhas[1]!.textContent).toContain("buscar");
    expect(linhas[1]!.textContent).toContain("Atendente");
    expect(linhas[2]!.textContent).toContain("listar");
    expect(within(linhas[2]!).getAllByText("—").length).toBe(2);
    expect(linhas[3]!.textContent).toContain("Servidor fin");
    expect(linhas[4]!.textContent).toContain("boleto");
  });
});
