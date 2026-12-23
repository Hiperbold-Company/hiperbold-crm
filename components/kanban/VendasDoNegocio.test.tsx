import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { VendaDoNegocio as Venda } from "@/lib/schemas/lead-vendas";

const sessao = vi.hoisted(() => ({ papel: "agent" }));
const editar = vi.hoisted(() => ({ mutateAsync: vi.fn(async (_: unknown) => ({ lead: {} })) }));

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }) }));
vi.mock("@/hooks/auth/AuthProvider", () => ({
  useActiveOrg: () => ({ currency: "BRL", role: sessao.papel, orgId: "org-1" }),
  useAuth: () => ({ user: { id: "eu" }, activeOrg: null }),
  useUser: () => ({ id: "eu" }),
  usePapelNaOrganizacao: () => sessao.papel,
  useFusoDaOrganizacao: () => "America/Sao_Paulo",
  usePermission: () => true,
}));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock("@/hooks/i18n/useT", () => ({ useT: () => (s: string) => s }));
vi.mock("@/components/feedback/ApiErrorToast", () => ({ showApiError: vi.fn() }));
vi.mock("@/hooks/kanban/useUpdateLead", () => ({
  useEditLead: () => ({ mutateAsync: editar.mutateAsync, isPending: false }),
}));

import { EditLeadDialog } from "@/components/kanban/EditLeadDialog";
import { LeadFieldsForm } from "@/components/kanban/LeadFieldsForm";
import { VendasDoNegocio } from "@/components/kanban/VendasDoNegocio";
import { ProvedorDeConfirmacao } from "@/components/ui/confirmar";

const venda = (id: string, extra: Partial<Venda> = {}): Venda => ({
  id, lead_id: "n1", valor_cents: 18000, data: "2026-12-01", observacao: null, created_by: "eu",
  created_at: "2026-12-01T12:00:00Z", ...extra,
});

/** O servidor: guarda as vendas e o que recebeu. `falhas` recusa as N próximas gravações. */
let vendas: Venda[];
let falhas: number;
let leituraFalha: boolean;
let pedidos: Array<{ metodo: string; url: string; corpo: unknown; chave: string | null }>;

const json = (corpo: unknown, status = 200) =>
  new Response(JSON.stringify(corpo), { status, headers: { "content-type": "application/json" } });

beforeEach(() => {
  window.sessionStorage.clear();
  vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-12-22T02:00:00Z") }); // 21/12 em São Paulo
  sessao.papel = "agent";
  vendas = [];
  falhas = 0;
  leituraFalha = false;
  pedidos = [];
  editar.mutateAsync.mockClear();
  vi.stubGlobal("fetch", vi.fn(async (url: string, init: RequestInit = {}) => {
    const metodo = init.method ?? "GET";
    if (!String(url).includes("/vendas")) return json({ data: [] });
    if (metodo === "GET") {
      return leituraFalha ? json({ error: { code: "internal_error", message: "x" } }, 500) : json({ data: vendas });
    }
    pedidos.push({
      metodo,
      url: String(url),
      corpo: init.body ? JSON.parse(String(init.body)) : null,
      chave: new Headers(init.headers).get("idempotency-key"),
    });
    if (falhas > 0) {
      falhas -= 1;
      return json({ error: { code: "internal_error", message: "x" } }, 500);
    }
    if (metodo === "DELETE") vendas = vendas.filter((v) => !String(url).endsWith(v.id));
    return json({ data: { id: "nova", lead_value_cents: 1 } }, metodo === "POST" ? 201 : 200);
  }));
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

function comQuery(ui: ReactElement) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <ProvedorDeConfirmacao>{ui}</ProvedorDeConfirmacao>
    </QueryClientProvider>,
  );
}
const bloco = (podeRegistrar = true, registroLigado = true) => (
  <VendasDoNegocio
    leadId="n1" titulo="Plano clínica" moeda="BRL" podeRegistrar={podeRegistrar} registroLigado={registroLigado} aberto
  />
);

async function preencher(valor: string) {
  await userEvent.click(await screen.findByTestId("abrir-registrar-venda"));
  await userEvent.type(screen.getByLabelText("Valor da venda"), valor);
}

describe("bloco de vendas da ficha", () => {
  it("lista as vendas e a soma", async () => {
    vendas = [venda("a", { observacao: "plano anual" }), venda("b", { valor_cents: 2000 })];
    comQuery(bloco());
    expect(await screen.findAllByTestId("venda-do-negocio")).toHaveLength(2);
    expect(screen.getByText("plano anual")).toBeTruthy();
    expect(screen.getByTestId("vendas-total").textContent).toMatch(/2 vendas.*200,00/);
  });

  it("sem venda mostra o vazio; quem só lê não vê ação nenhuma", async () => {
    const { unmount } = comQuery(bloco(false));
    expect((await screen.findByTestId("vendas-vazio")).textContent).toBe("Nenhuma venda registrada neste negócio.");
    expect(screen.queryByTestId("abrir-registrar-venda")).toBeNull();
    unmount();
    vendas = [venda("a")];
    comQuery(bloco(false));
    await screen.findByTestId("venda-do-negocio");
    expect(screen.queryByTestId("venda-excluir")).toBeNull();
  });

  it("função desligada na empresa: lista, soma e exclusão ficam; o botão de registrar, não", async () => {
    vendas = [venda("a")];
    comQuery(bloco(true, false));
    expect(await screen.findByTestId("venda-do-negocio")).toBeTruthy();
    expect(screen.getByTestId("vendas-total")).toBeTruthy();
    expect(screen.queryByTestId("abrir-registrar-venda")).toBeNull();
    await userEvent.click(screen.getByTestId("venda-excluir"));
    await userEvent.click(within(await screen.findByTestId("confirmacao")).getByRole("button", { name: "Excluir venda" }));
    await waitFor(() => expect(pedidos.map((p) => p.metodo)).toEqual(["DELETE"]));
    // Sem venda nenhuma, o texto não manda registrar o que não dá.
    expect((await screen.findByTestId("vendas-vazio")).textContent).toBe("Nenhuma venda registrada neste negócio.");
  });

  it("falha na leitura não vira 'nenhuma venda': avisa e deixa tentar de novo", async () => {
    leituraFalha = true;
    comQuery(bloco());
    const tentar = await screen.findByRole("button", { name: "Tentar novamente" });
    expect(screen.queryByTestId("vendas-vazio")).toBeNull();
    leituraFalha = false;
    await userEvent.click(tentar);
    expect(await screen.findByTestId("vendas-vazio")).toBeTruthy();
  });

  it("registra com a data de hoje no fuso da empresa, e o valor lido na moeda do negócio", async () => {
    comQuery(bloco());
    await preencher("1.300,50");
    await userEvent.click(screen.getByTestId("registrar-venda-salvar"));
    await waitFor(() => expect(screen.queryByTestId("registrar-venda")).toBeNull());
    expect(pedidos).toEqual([
      expect.objectContaining({
        metodo: "POST",
        corpo: { valor_cents: 130050, data: "2026-12-21", observacao: null },
        chave: expect.stringMatching(/^[0-9a-f-]{36}$/),
      }),
    ]);
  });

  it("zero e data futura não são enviados", async () => {
    comQuery(bloco());
    await preencher("0");
    const salvar = screen.getByTestId("registrar-venda-salvar") as HTMLButtonElement;
    expect(salvar.disabled).toBe(true);
    expect(screen.getByText("O valor da venda precisa ser maior que zero.")).toBeTruthy();
    expect((screen.getByLabelText("Data da venda") as HTMLInputElement).max).toBe("2026-12-21");
  });

  it("reenviar depois de um erro usa a MESMA chave; a recompra igual, outra", async () => {
    falhas = 1;
    comQuery(bloco());
    await preencher("77");
    await userEvent.click(screen.getByTestId("registrar-venda-salvar"));
    await waitFor(() => expect(pedidos).toHaveLength(1));
    await waitFor(() => expect((screen.getByTestId("registrar-venda-salvar") as HTMLButtonElement).disabled).toBe(false));
    await userEvent.click(screen.getByTestId("registrar-venda-salvar"));
    await waitFor(() => expect(screen.queryByTestId("registrar-venda")).toBeNull());
    await preencher("77");
    await userEvent.click(screen.getByTestId("registrar-venda-salvar"));
    await waitFor(() => expect(pedidos).toHaveLength(3));
    expect(pedidos[1]!.chave).toBe(pedidos[0]!.chave);
    expect(pedidos[2]!.chave).not.toBe(pedidos[0]!.chave);
  });

  it("a chave da tentativa sem resposta sobrevive a recarregar a página, sem guardar a observação", async () => {
    falhas = 1;
    comQuery(bloco());
    await preencher("77");
    await userEvent.type(screen.getByLabelText("Observação (opcional)"), "segredo");
    await userEvent.click(screen.getByTestId("registrar-venda-salvar"));
    await waitFor(() => expect(pedidos).toHaveLength(1));
    expect(JSON.stringify({ ...window.sessionStorage })).not.toContain("segredo");
    // Recarregar: módulo novo, a mesma aba.
    vi.resetModules();
    const { useMutacoesDasVendas } = await import("@/hooks/leads/useVendasDoNegocio");
    const { QueryClient: QC, QueryClientProvider: Prov } = await import("@tanstack/react-query");
    const { renderHook } = await import("@testing-library/react");
    const { createElement } = await import("react");
    const { result } = renderHook(() => useMutacoesDasVendas("n1"), {
      wrapper: ({ children }) => createElement(Prov, { client: new QC() }, children),
    });
    await result.current.registrar.mutateAsync({ valor_cents: 7700, data: "2026-12-21", observacao: "segredo" });
    expect(pedidos[1]!.chave).toBe(pedidos[0]!.chave);
  });

  it("negócio já ganho e com valor: a janela avisa que ele continua contando; na segunda venda, não", async () => {
    const ganho = (
      <VendasDoNegocio
        leadId="n1" titulo="Plano" moeda="BRL" podeRegistrar registroLigado aberto
        fechamento={{ valor_cents: 1_000_000, closed_at: "2026-10-01T02:30:00Z" }}
      />
    );
    const { unmount } = comQuery(ganho);
    await userEvent.click(await screen.findByTestId("abrir-registrar-venda"));
    expect(screen.getByTestId("venda-aviso-fechamento").textContent).toMatch(/10\.000,00 \(30\/09\/2026\)/);
    unmount();
    vendas = [venda("nova"), venda("f", { do_fechamento: true, valor_cents: 1_000_000 })];
    comQuery(ganho);
    expect(await screen.findByTestId("venda-do-fechamento")).toBeTruthy();
    // A do fechamento sai sozinha: só a registrada tem lixeira.
    expect(screen.getAllByTestId("venda-excluir")).toHaveLength(1);
    await userEvent.click(screen.getByTestId("abrir-registrar-venda"));
    expect(screen.queryByTestId("venda-aviso-fechamento")).toBeNull();
  });

  it("atendente só exclui a própria venda, e só depois de confirmar", async () => {
    vendas = [venda("minha"), venda("alheia", { created_by: "outro" })];
    comQuery(bloco());
    const lixeiras = await screen.findAllByTestId("venda-excluir");
    expect(lixeiras).toHaveLength(1);
    await userEvent.click(lixeiras[0]!);
    expect(pedidos).toHaveLength(0);
    await userEvent.click(within(await screen.findByTestId("confirmacao")).getByRole("button", { name: "Excluir venda" }));
    await waitFor(() => expect(pedidos.map((p) => p.metodo)).toEqual(["DELETE"]));
    expect(pedidos[0]!.url).toContain("/leads/n1/vendas/minha");
  });

  it("gerente exclui a de qualquer pessoa", async () => {
    sessao.papel = "manager";
    vendas = [venda("minha"), venda("alheia", { created_by: "outro" })];
    comQuery(bloco());
    expect(await screen.findAllByTestId("venda-excluir")).toHaveLength(2);
  });
});

describe("o campo Valor do negócio com vendas", () => {
  const negocio = (extra: Record<string, unknown> = {}) =>
    ({
      id: "n1", organization_id: "org-1", pipeline_id: "f", stage_id: "e", title: "Plano", description: null,
      value_cents: 20000, valor_pelas_vendas: true, currency: "BRL", tags: [], custom_fields: {}, ...extra,
    }) as never;
  const patch = () => (editar.mutateAsync.mock.calls[0]![0] as { patch: Record<string, unknown> }).patch;

  it("na ficha: mostra a soma, não deixa digitar e não envia o valor", async () => {
    vendas = [venda("a"), venda("b", { valor_cents: 2000 })];
    comQuery(<LeadFieldsForm lead={negocio()} pipelineId="f" fieldDefs={[]} />);
    expect(await screen.findByTestId("valor-pelas-vendas")).toBeTruthy();
    const campo = document.getElementById("valueReais") as HTMLInputElement;
    expect(campo.readOnly).toBe(true);
    await waitFor(() => expect(campo.value).toMatch(/200[.,]00/));
    await userEvent.click(screen.getByRole("button", { name: /Salvar/ }));
    await waitFor(() => expect(editar.mutateAsync).toHaveBeenCalled());
    expect(patch()).not.toHaveProperty("value_cents");
  });

  it("em Editar: idem", async () => {
    comQuery(<EditLeadDialog open onOpenChange={() => {}} lead={negocio()} pipelineId="f" />);
    expect((document.getElementById("valueReais") ?? screen.getByLabelText(/Valor \(/) as HTMLElement).hasAttribute("readonly")).toBe(true);
    await userEvent.click(screen.getByRole("button", { name: /Salvar/ }));
    await waitFor(() => expect(editar.mutateAsync).toHaveBeenCalled());
    expect(patch()).not.toHaveProperty("value_cents");
  });
});
