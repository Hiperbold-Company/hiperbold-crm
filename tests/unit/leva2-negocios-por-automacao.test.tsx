// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }),
  usePathname: () => "/app/automacoes",
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock("@/hooks/i18n/useT", () => ({ useT: () => (s: string) => s }));
vi.mock("@/hooks/auth/AuthProvider", () => ({
  useFusoDaOrganizacao: () => "America/Sao_Paulo",
  useActiveOrg: () => ({ orgId: "org-1", name: "Loja", role: "admin" }),
  useAuth: () => ({ user: { id: "u-1" }, activeOrg: { orgId: "org-1", role: "admin" } }),
  usePermission: () => true,
}));
vi.mock("@/lib/logger", () => ({ logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn() } }));

import { AutomacoesList } from "@/app/app/automacoes/_components/AutomacoesList";
import {
  inicioDoMesAnteriorNoFuso,
  negociosCriadosPorAutomacao,
  variacaoPercentual,
} from "@/lib/automacoes/negocios-criados";
import { logger } from "@/lib/logger";
import { ProvedorDoRedesign } from "@/lib/redesign/contexto";

const A1 = { id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", name: "Novo lead", status: "active", active_version_id: "v1", handoff_policy: "pause", updated_at: "2026-11-18T12:00:00Z" };
const A2 = { ...A1, id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", name: "Proposta" };

function montar(ligado: boolean, negociosCriados?: Parameters<typeof AutomacoesList>[0]["negociosCriados"]) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const lista = (
    <QueryClientProvider client={qc}>
      <AutomacoesList initialData={[A1, A2] as never} followups={[]} regras={[]} negociosCriados={negociosCriados} />
    </QueryClientProvider>
  );
  return render(ligado ? <ProvedorDoRedesign ligado>{lista}</ProvedorDoRedesign> : lista);
}

beforeEach(() => {
  vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ data: [] }), { status: 200 })));
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe("variacaoPercentual", () => {
  it("calcula e arredonda; sem base no mês anterior não há variação", () => {
    expect(variacaoPercentual(112, 100)).toBe(12);
    expect(variacaoPercentual(95, 100)).toBe(-5);
    expect(variacaoPercentual(5, 0)).toBeNull();
    expect(variacaoPercentual(0, 0)).toBeNull();
    expect(variacaoPercentual(null, 10)).toBeNull();
    expect(variacaoPercentual(10, null)).toBeNull();
    expect(variacaoPercentual(0, 4)).toBe(-100);
  });
});

describe("inicioDoMesAnteriorNoFuso", () => {
  it("vira o ano em janeiro e respeita o fuso (SP = UTC-3)", () => {
    expect(inicioDoMesAnteriorNoFuso(new Date("2027-01-10T12:00:00Z"), "America/Sao_Paulo").toISOString()).toBe("2026-12-01T03:00:00.000Z");
    expect(inicioDoMesAnteriorNoFuso(new Date("2026-12-01T02:00:00Z"), "America/Sao_Paulo").toISOString()).toBe("2026-10-01T03:00:00.000Z");
  });
});

function bancoFalso(resposta: { data: unknown; error: { code: string } | null } | Error) {
  const chamadas: Array<{ nome: string; args: Record<string, unknown> }> = [];
  const db = {
    rpc: async (nome: string, args: Record<string, unknown>) => {
      chamadas.push({ nome, args });
      if (resposta instanceof Error) throw resposta;
      return resposta;
    },
  };
  return { db: db as never, chamadas };
}

describe("negociosCriadosPorAutomacao", () => {
  const agora = new Date("2026-12-15T15:00:00Z");

  it("uma só chamada à RPC, com a organização e as duas janelas no fuso; automação ausente conta 0", async () => {
    const { db, chamadas } = bancoFalso({ data: [{ pointer_id: A1.id, mes: 12, mes_anterior: "10" }], error: null });
    const r = await negociosCriadosPorAutomacao(db, "org-1", [A1.id, A2.id], "America/Sao_Paulo", agora);
    expect(r[A1.id]).toEqual({ noMes: 12, noMesAnterior: 10 });
    expect(r[A2.id]).toEqual({ noMes: 0, noMesAnterior: 0 });
    expect(chamadas).toEqual([
      {
        nome: "fn_negocios_criados_por_automacao",
        args: { p_org: "org-1", p_inicio_mes: "2026-12-01T03:00:00.000Z", p_inicio_mes_anterior: "2026-11-01T03:00:00.000Z" },
      },
    ]);
  });

  it("erro da RPC vira null em todas, com logger.warn", async () => {
    const { db } = bancoFalso({ data: null, error: { code: "57014" } });
    const r = await negociosCriadosPorAutomacao(db, "org-1", [A1.id, A2.id], "America/Sao_Paulo", agora);
    expect(r[A1.id]).toEqual({ noMes: null, noMesAnterior: null });
    expect(r[A2.id]).toEqual({ noMes: null, noMesAnterior: null });
    expect(logger.warn).toHaveBeenCalled();
  });

  it("exceção também não derruba: null + logger.warn; sem automações nem chama o banco", async () => {
    const { db, chamadas } = bancoFalso(new Error("rede"));
    const r = await negociosCriadosPorAutomacao(db, "org-1", [A1.id], "America/Sao_Paulo", agora);
    expect(r[A1.id]).toEqual({ noMes: null, noMesAnterior: null });
    expect(logger.warn).toHaveBeenCalled();
    expect(await negociosCriadosPorAutomacao(db, "org-1", [], null, agora)).toEqual({});
    expect(chamadas).toHaveLength(1);
  });
});

describe("Automações — negócios criados (B38/B39)", () => {
  it("desligado: nada aparece", () => {
    montar(false, { [A1.id]: { noMes: 12, noMesAnterior: 10 } });
    expect(screen.queryByTestId("negocios-criados-do-mes")).toBeNull();
    expect(screen.queryByText("Negócios criados")).toBeNull();
  });

  it("ligado: contagem e variação por automação; resumo soma e mostra a variação", () => {
    montar(true, { [A1.id]: { noMes: 12, noMesAnterior: 10 }, [A2.id]: { noMes: 1, noMesAnterior: 0 } });
    const linhas = screen.getAllByTestId("linha-automacao");
    const l1 = within(linhas.find((l) => l.getAttribute("data-id") === A1.id)!);
    expect(l1.getByText("12 negócios criados este mês")).toBeTruthy();
    expect(l1.getByTestId("variacao-negocios-criados").textContent).toBe("+20%");
    const l2 = within(linhas.find((l) => l.getAttribute("data-id") === A2.id)!);
    expect(l2.getByText("1 negócio criado este mês")).toBeTruthy();
    expect(l2.queryByTestId("variacao-negocios-criados")).toBeNull();
    const itens = within(screen.getByRole("list", { name: "Resumo" })).getAllByRole("listitem").map((li) => li.textContent);
    // Soma de ontem: 10 + 0 = 10; hoje 13: +30%.
    expect(itens).toContain("Negócios criados13+30% contra o mês anterior");
  });

  it("variação negativa usa o sinal de menos; contagem que falhou mostra '—' e tira o total", () => {
    montar(true, { [A1.id]: { noMes: 95, noMesAnterior: 100 }, [A2.id]: { noMes: null, noMesAnterior: null } });
    const l1 = within(screen.getAllByTestId("linha-automacao").find((l) => l.getAttribute("data-id") === A1.id)!);
    expect(l1.getByTestId("variacao-negocios-criados").textContent).toBe("−5%");
    const l2 = screen.getAllByTestId("linha-automacao").find((l) => l.getAttribute("data-id") === A2.id)!;
    expect(l2.textContent).toContain("Negócios criados: —");
    const itens = within(screen.getByRole("list", { name: "Resumo" })).getAllByRole("listitem").map((li) => li.textContent);
    expect(itens).toContain("Negócios criados—criados pelas automações este mês");
  });
});
