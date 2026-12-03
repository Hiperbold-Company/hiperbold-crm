/**
 * LEVA 1 (B9-B11) — Casos da IA: Desfecho, Duração e "Casos no mês" (só com o redesign ligado).
 *
 * B12 ("% que viraram venda") NÃO está aqui: `agent_cases.lead_id` nunca é gravado pelo motor.
 */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen } from "@testing-library/react";
import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { requireRole } from "@/lib/auth/require-role";
import { createAdminClient } from "@/lib/supabase/admin";
import { createClient } from "@/lib/supabase/server";
import { desfechoDoCaso, duracaoDoCaso } from "@/lib/escalacao/desfecho";
import { ProvedorDoRedesign } from "@/lib/redesign/contexto";

vi.mock("@/lib/auth/require-role", () => ({ requireRole: vi.fn() }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({ createClient: vi.fn() }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: vi.fn() }),
  usePathname: () => "/app/ai/cases",
  useSearchParams: () => new URLSearchParams(""),
}));
const useCasesMock = vi.hoisted(() => vi.fn());
vi.mock("@/hooks/ai/useCases", async () => {
  const actual = await vi.importActual<typeof import("@/hooks/ai/useCases")>("@/hooks/ai/useCases");
  return { ...actual, useCases: (...a: unknown[]) => useCasesMock(...a) };
});
vi.mock("@/app/app/ai/cases/_components/CaseDetail", () => ({ CaseDetail: () => null }));

import { CaseList } from "@/app/app/ai/cases/_components/CaseList";

const ORG = "22222222-2222-4222-8222-222222222222";
const OUTRA_ORG = "99999999-9999-4999-8999-999999999999";

afterEach(cleanup);

describe("desfechoDoCaso — um rótulo legível para cada status existente", () => {
  it.each([
    ["awaiting_human", "Em andamento, aguardando você"],
    ["awaiting_lead", "Em andamento, aguardando o cliente"],
    ["resolved", "Resolvido"],
    ["escalated", "Passou para atendimento humano"],
    ["cancelled", "Encerrado sem necessidade"],
  ])("%s -> %s", (status, rotulo) => {
    expect(desfechoDoCaso(status)).toBe(rotulo);
  });

  it("status desconhecido cai no genérico, sem expor o enum cru", () => {
    expect(desfechoDoCaso("status_do_futuro")).toBe("Em andamento");
  });
});

describe("duracaoDoCaso", () => {
  const agora = new Date("2026-12-01T12:00:00Z");

  it("caso fechado: de opened_at até closed_at", () => {
    expect(
      duracaoDoCaso({ opened_at: "2026-12-01T10:00:00Z", closed_at: "2026-12-01T11:30:00Z" }, agora),
    ).toEqual({ aberto: false, segundos: 5400 });
  });

  it("caso aberto: até agora, marcado como aberto", () => {
    expect(duracaoDoCaso({ opened_at: "2026-12-01T09:00:00Z", closed_at: null }, agora)).toEqual({
      aberto: true,
      segundos: 3 * 3600,
    });
  });

  it("nunca devolve duração negativa", () => {
    expect(duracaoDoCaso({ opened_at: "2026-12-02T00:00:00Z" }, agora).segundos).toBe(0);
  });
});

describe("GET /api/v1/ai/cases — casos no mês", () => {
  type Linha = Record<string, unknown>;

  /** Dublê que HONRA eq/in/gte: "contou só da org e do mês" significa que a linha sumiu da conta. */
  function admin(rows: Linha[]) {
    function consulta() {
      const filtros: Array<(l: Linha) => boolean> = [];
      let head = false;
      const c: Record<string, unknown> = {
        select: (_cols: string, opts?: { head?: boolean }) => {
          head = !!opts?.head;
          return c;
        },
        eq: (col: string, v: unknown) => (filtros.push((l) => l[col] === v), c),
        in: (col: string, v: unknown[]) => (filtros.push((l) => v.includes(l[col])), c),
        gte: (col: string, v: string) => (filtros.push((l) => String(l[col]) >= v), c),
        order: () => c,
        limit: () => c,
        then: (ok: (v: unknown) => unknown) => {
          const achadas = rows.filter((l) => filtros.every((f) => f(l)));
          return Promise.resolve(
            head ? { count: achadas.length, data: null, error: null } : { data: achadas, error: null },
          ).then(ok);
        },
      };
      return c;
    }
    return { from: () => consulta() };
  }

  const caso = (id: string, extra: Linha): Linha => ({
    id,
    organization_id: ORG,
    title: id,
    summary: "s",
    blocker: "b",
    kind: "outro",
    conversation_id: `conv-${id}`,
    conversations: { contacts: { name: "Fulano", phone_number: "+55" } },
    ...extra,
  });

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-15T15:00:00Z"));
    vi.mocked(requireRole).mockResolvedValue({
      ok: true,
      user: { id: "u", idioma: "pt-BR" },
      org: { orgId: ORG, name: "Org", role: "agent", timezone: "America/Sao_Paulo" },
    } as unknown as Awaited<ReturnType<typeof requireRole>>);
  });
  afterEach(() => vi.useRealTimers());

  async function chamar(rows: Linha[], visiveis: string[]) {
    vi.mocked(createAdminClient).mockReturnValue(admin(rows) as unknown as ReturnType<typeof createAdminClient>);
    // Cliente de sessão: agent_cases -> conversation_id; conversations -> as visíveis.
    vi.mocked(createClient).mockResolvedValue({
      from: (tabela: string) => {
        const c: Record<string, unknown> = {};
        for (const m of ["select", "eq", "in"]) c[m] = () => c;
        c.then = (ok: (v: unknown) => unknown) =>
          Promise.resolve({
            data: tabela === "conversations"
              ? visiveis.map((id) => ({ id }))
              : rows.map((r) => ({ conversation_id: r.conversation_id })),
            error: null,
          }).then(ok);
        return c;
      },
    } as unknown as Awaited<ReturnType<typeof createClient>>);
    const { GET } = await import("@/app/api/v1/ai/cases/route");
    const res = await GET(new NextRequest("http://localhost/api/v1/ai/cases?status=resolved"));
    return (await res.json()) as {
      data: { cases: Array<{ id: string; desfecho: string; duracao: { aberto: boolean; segundos: number } }>; cases_this_month: number | null };
    };
  }

  it("conta só os casos do mês corrente da organização da sessão, e devolve desfecho e duração", async () => {
    const rows = [
      caso("a", { status: "resolved", opened_at: "2026-12-03T10:00:00Z", closed_at: "2026-12-03T12:00:00Z" }),
      caso("b", { status: "escalated", opened_at: "2026-12-10T10:00:00Z", closed_at: "2026-12-10T10:30:00Z" }),
      // mês anterior: fora
      caso("c", { status: "resolved", opened_at: "2026-11-20T10:00:00Z", closed_at: "2026-11-20T11:00:00Z" }),
      // outra organização: fora, mesmo no mês
      caso("d", { status: "resolved", organization_id: OUTRA_ORG, opened_at: "2026-12-05T10:00:00Z", closed_at: "2026-12-05T11:00:00Z" }),
    ];
    const { data } = await chamar(rows, ["conv-a", "conv-b", "conv-c", "conv-d"]);
    expect(data.cases_this_month).toBe(2);
    const a = data.cases.find((c) => c.id === "a")!;
    expect(a.desfecho).toBe("Resolvido");
    expect(a.duracao).toEqual({ aberto: false, segundos: 7200 });
    expect(data.cases.find((c) => c.id === "b")!.desfecho).toBe("Passou para atendimento humano");
    expect(data.cases.map((c) => c.id)).not.toContain("d");
  });

  it("não conta caso de conversa que a sessão não enxerga", async () => {
    const rows = [
      caso("a", { status: "resolved", opened_at: "2026-12-03T10:00:00Z", closed_at: "2026-12-03T12:00:00Z" }),
      caso("b", { status: "resolved", opened_at: "2026-12-04T10:00:00Z", closed_at: "2026-12-04T12:00:00Z" }),
    ];
    const { data } = await chamar(rows, ["conv-a"]);
    expect(data.cases_this_month).toBe(1);
  });
});

describe("CaseList — colunas Desfecho e Duração e KPI Casos no mês", () => {
  function montar(data: unknown) {
    useCasesMock.mockReturnValue({ isLoading: false, data });
    const qc = new QueryClient();
    return render(
      <QueryClientProvider client={qc}>
        <ProvedorDoRedesign ligado>
          <CaseList />
        </ProvedorDoRedesign>
      </QueryClientProvider>,
    );
  }
  const base = {
    summary: "s",
    blocker: "b",
    kind: "outro",
    conversation_id: "c",
    contact_name: "Maria",
    contact_phone: null,
  };

  it("mostra desfecho, duração do fechado, 'aberto há' do aberto e o KPI do mês", () => {
    montar({
      open_count: 1,
      cases_this_month: 7,
      cases: [
        { ...base, id: "1", title: "Fechado", status: "resolved", opened_at: "2026-12-01T10:00:00Z", closed_at: "2026-12-01T12:00:00Z", desfecho: "Resolvido", duracao: { aberto: false, segundos: 7200 } },
        { ...base, id: "2", title: "Aberto", status: "awaiting_human", opened_at: "2026-12-01T10:00:00Z", closed_at: null, desfecho: "Em andamento, aguardando você", duracao: { aberto: true, segundos: 10800 } },
      ],
    });
    expect(screen.getByText("Casos no mês")).toBeTruthy();
    expect(screen.getByText("7")).toBeTruthy();
    const desfechos = screen.getAllByTestId("case-desfecho").map((n) => n.textContent);
    expect(desfechos).toEqual(["Resolvido", "Em andamento, aguardando você"]);
    const duracoes = screen.getAllByTestId("case-duracao").map((n) => n.textContent ?? "");
    expect(duracoes[0]).toMatch(/2/);
    expect(duracoes[0]).not.toMatch(/aberto/);
    expect(duracoes[1]).toMatch(/^aberto há .*3/);
  });

  it("sem o dado do mês, o KPI é omitido em vez de inventar zero", () => {
    montar({ open_count: 0, cases_this_month: null, cases: [] });
    expect(screen.queryByText("Casos no mês")).toBeNull();
  });
});
