/**
 * AUTOMAÇÕES NA ONDA 7 — lista igual ao protótipo v49 (Automacoes.dc.html):
 * 4 números no cabeçalho, busca com lupa e contador, cartão com ícone, última
 * execução com a contagem do mês e ações em texto (Exportar antes de Duplicar).
 * Desligado, o DOM é o de sempre (o retrato fica em redesign-onda4-automacoes).
 *
 * Ficam de fora por falta de dado: "Quando…/Então…" do cartão, "Negócios
 * criados", "Precisam de atenção" e as falhas por automação.
 *
 * NÃO prova a aparência: jsdom não pinta.
 */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: vi.fn(), push: vi.fn(), replace: vi.fn() }),
  usePathname: () => "/app/automacoes",
  useSearchParams: () => new URLSearchParams(""),
}));
vi.mock("@/hooks/i18n/useT", () => ({ useT: () => (s: string) => s }));
vi.mock("@/hooks/auth/AuthProvider", () => ({
  useFusoDaOrganizacao: () => "America/Sao_Paulo",
  useActiveOrg: () => ({ orgId: "org-1", name: "Loja", role: "admin" }),
  useAuth: () => ({ user: { id: "u-1" }, activeOrg: { orgId: "org-1", role: "admin" } }),
  usePermission: () => true,
}));

import { AutomacoesList } from "@/app/app/automacoes/_components/AutomacoesList";
import { ProvedorDoRedesign } from "@/lib/redesign/contexto";

const AUTOMACAO = {
  id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
  name: "Novo lead do Facebook",
  status: "active",
  active_version_id: "v1",
  handoff_policy: "pause",
  updated_at: "2026-11-18T12:00:00Z",
};
const RASCUNHO = { ...AUTOMACAO, id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", name: "Proposta enviada", status: "draft", active_version_id: null };
const REGRA = {
  id: "r1",
  name: "Aviso de negócio ganho",
  is_active: true,
  last_run_at: "2026-11-20T15:00:00Z",
  updated_at: "2026-11-01T12:00:00Z",
  migrated_to_pointer_id: null,
  conversivel: true,
};

function montar(ligado: boolean, extra: { execucoesNoMes?: Record<string, number>; falhasNoMes?: Record<string, number> } = {}) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const lista = (
    <QueryClientProvider client={qc}>
      <AutomacoesList
        initialData={[AUTOMACAO, RASCUNHO] as never}
        followups={[]}
        regras={[REGRA]}
        ultimasExecucoes={{ [AUTOMACAO.id]: "2026-11-23T13:00:00Z" }}
        {...extra}
      />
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
});

describe("Automações — onda 7", () => {
  it("desligado: sem números, sem contador, sem ícone e Duplicar antes de Exportar", () => {
    const { container } = montar(false, { execucoesNoMes: { [AUTOMACAO.id]: 9 }, falhasNoMes: { [AUTOMACAO.id]: 2 } });
    expect(screen.queryByRole("list", { name: "Resumo" })).toBeNull();
    expect(screen.queryByText(/vezes este mês/)).toBeNull();
    expect(screen.queryByText(/falharam/)).toBeNull();
    expect(screen.queryByText("3 automações")).toBeNull();
    expect(container.querySelector("[data-rd-automacoes]")).toBeNull();
    const rodape = within(screen.getAllByTestId("linha-automacao")[0]!);
    const botoes = rodape.getAllByRole("button").map((b) => b.getAttribute("data-testid"));
    expect(botoes.indexOf("duplicar-automacao")).toBeLessThan(botoes.indexOf("exportar-automacao"));
  });

  it("ligado: os números que a lista permite calcular, sem inventar os outros", () => {
    montar(true, { execucoesNoMes: { [AUTOMACAO.id]: 9 }, falhasNoMes: { [AUTOMACAO.id]: 2 } });
    const resumo = within(screen.getByRole("list", { name: "Resumo" }));
    const itens = resumo.getAllByRole("listitem").map((li) => li.textContent);
    expect(itens).toEqual([
      "Ligadas agora2de 3 automações",
      "Rodaram este mês9execuções de automações e follow-ups",
      "Em rascunho1ainda não publicadas",
      "Precisam de atenção1com execução que falhou este mês",
    ]);
    expect(screen.queryByText("Negócios criados")).toBeNull();
  });

  it("ligado sem a contagem do mês: 'Rodaram este mês' não aparece (nada de zero falso)", () => {
    montar(true);
    expect(screen.queryByText("Rodaram este mês")).toBeNull();
    expect(screen.queryByText(/vezes este mês/)).toBeNull();
    expect(screen.queryByText("Precisam de atenção")).toBeNull();
    expect(screen.queryByText(/falharam|falhou/)).toBeNull();
    expect(screen.getByText("Ligadas agora")).toBeTruthy();
  });

  it("ligado: selo 'N falharam' só no cartão com falha; zero falha mostra 0 em 'Precisam de atenção'", () => {
    montar(true, { execucoesNoMes: { [AUTOMACAO.id]: 9 }, falhasNoMes: { [AUTOMACAO.id]: 2 } });
    const cartao = screen.getAllByTestId("linha-automacao").find((li) => li.getAttribute("data-id") === AUTOMACAO.id)!;
    expect(within(cartao).getByText("2 falharam")).toBeTruthy();
    const rascunho = screen.getAllByTestId("linha-automacao").find((li) => li.getAttribute("data-id") === RASCUNHO.id)!;
    expect(within(rascunho).queryByText(/falhou|falharam/)).toBeNull();
    cleanup();
    montar(true, { execucoesNoMes: {}, falhasNoMes: {} });
    expect(screen.queryByText(/falharam/)).toBeNull();
    expect(screen.getByText("nenhuma execução falhou este mês")).toBeTruthy();
  });

  it("ligado: contador acompanha a busca", () => {
    montar(true);
    expect(screen.getByText("3 automações")).toBeTruthy();
    fireEvent.change(screen.getByTestId("busca-de-automacoes"), { target: { value: "facebook" } });
    expect(screen.getByText("1 automação")).toBeTruthy();
  });

  it("ligado: cartão com ícone, 'N vezes este mês' e ações em texto na ordem Ver execuções, Exportar, Duplicar, Excluir", () => {
    const { container } = montar(true, { execucoesNoMes: { [AUTOMACAO.id]: 9 }, falhasNoMes: {} });
    const cartao = screen.getAllByTestId("linha-automacao").find((li) => li.getAttribute("data-id") === AUTOMACAO.id)!;
    expect(cartao.querySelector('[data-rd-automacoes="icone"]')).toBeTruthy();
    expect(within(cartao).getByText("9 vezes este mês")).toBeTruthy();
    const ordem = Array.from(cartao.querySelectorAll('[data-rd-automacoes="cartao-rodape"] a, [data-rd-automacoes="cartao-rodape"] button')).map(
      (el) => (el.textContent ?? "").trim(),
    );
    expect(ordem).toEqual(["Ver execuções", "Exportar", "Duplicar", "Excluir"]);
    // O rascunho não tem contagem no mapa: nenhum número inventado.
    const rascunho = screen.getAllByTestId("linha-automacao").find((li) => li.getAttribute("data-id") === RASCUNHO.id)!;
    expect(within(rascunho).queryByText(/vezes este mês/)).toBeNull();
    // A regra antiga nunca ganha contagem (só tem a última execução).
    const regra = screen.getByTestId("linha-regra");
    expect(within(regra).queryByText(/vez(es)? este mês/)).toBeNull();
    expect(container.querySelector('[data-rd-automacoes="contagem"]')).toBeTruthy();
  });

  it("ligado: nenhuma função some (mesmos controles dos cartões)", () => {
    const rotulos = (ligado: boolean) => {
      const { container, unmount } = montar(ligado);
      const r = Array.from(container.querySelectorAll("li[data-testid^='linha-'] [data-testid]"))
        .map((el) => `${el.getAttribute("data-testid") ?? ""}|${(el.textContent ?? "").trim()}`)
        .sort();
      unmount();
      return r;
    };
    expect(rotulos(true)).toEqual(rotulos(false));
  });
});
