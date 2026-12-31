/**
 * TAREFAS NA ONDA 7 — igual ao protótipo v49 (Tarefas.dc.html): Lista/Calendário
 * ao lado do título, "N tarefas em aberto" e "Nova tarefa" no topo; Minhas/Da
 * equipe; chips Todas/Atrasadas/Hoje/Próximas com contagem; "Mostrar
 * concluídas"; lista agrupada por prazo. Desligado, a tela de sempre.
 *
 * O `useTasks` é o de verdade; só o `fetch` é dublê (a URL que sai prova o que
 * a rota devolve). NÃO prova a aparência: jsdom não pinta.
 */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ProvedorDoRedesign } from "@/lib/redesign/contexto";

vi.mock("@/hooks/i18n/useT", () => ({ useT: () => (texto: string) => texto }));
vi.mock("@/hooks/i18n/useLocaleDeData", () => ({ useTagDeIdioma: () => "pt-BR" }));
vi.mock("@/hooks/auth/AuthProvider", () => ({ useUser: () => ({ id: "u-eu" }), useRecebeAtendimento: () => true }));
vi.mock("@/hooks/inbox/useAssignableMembers", () => ({
  useAssignableMembers: () => ({ isSuccess: true, data: [{ user_id: "u-ana", full_name: "Ana Paula Ramos" }] }),
}));
vi.mock("next/link", () => ({
  default: ({ href, children, ...r }: { href: string; children: React.ReactNode }) => (
    <a href={href} {...r}>
      {children}
    </a>
  ),
}));

import { TarefasClient } from "@/app/app/tasks/_components/TarefasClient";

const DIA = 86_400_000;
function tarefa(id: string, title: string, deslocamentoDias: number | null, extra: Record<string, unknown> = {}) {
  const base = new Date();
  base.setHours(15, 0, 0, 0);
  return {
    id,
    organization_id: "o1",
    title,
    description: null,
    due_date: deslocamentoDias === null ? null : new Date(base.getTime() + deslocamentoDias * DIA).toISOString(),
    priority: "high",
    status: "pending",
    lead_id: null,
    contact_id: null,
    demanda_id: null,
    assigned_to: "u-ana",
    created_by: null,
    created_at: base.toISOString(),
    updated_at: base.toISOString(),
    lead: null,
    ...extra,
  };
}

const TAREFAS = [
  tarefa("t1", "Ligar para confirmar o contrato", -3, { lead_id: "l1", lead: { id: "l1", title: "Souza Imóveis" } }),
  tarefa("t2", "Reunião de implantação", 0),
  tarefa("t3", "Revisar a lista de contatos", 2),
  tarefa("t4", "Contrato assinado", -1, { status: "done" }),
];

const fetchEspiao = vi.fn(async (url: string) => {
  const aberto = String(url).includes("aberto=true");
  const tasks = aberto ? TAREFAS.filter((x) => x.status !== "done") : TAREFAS;
  return new Response(JSON.stringify({ data: { tasks } }), {
    status: 200,
    headers: { "Content-Type": "application/json" },
  });
});

beforeEach(() => {
  fetchEspiao.mockClear();
  vi.stubGlobal("fetch", fetchEspiao);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function renderTela(ligado: boolean) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const miolo = (
    <QueryClientProvider client={client}>
      <TarefasClient podeEditar funis={[]} />
    </QueryClientProvider>
  );
  return render(ligado ? <ProvedorDoRedesign ligado>{miolo}</ProvedorDoRedesign> : miolo);
}

describe("Tarefas — onda 7", () => {
  it("desligado: a tela de sempre (seletores e Atualizar no topo, sem as peças do v49)", async () => {
    renderTela(false);
    await screen.findByText("Ligar para confirmar o contrato");
    expect(screen.getByRole("combobox", { name: "Responsável" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Atualizar" })).toBeTruthy();
    expect(screen.queryByText("Mostrar concluídas")).toBeNull();
    expect(screen.queryByRole("button", { name: "Da equipe" })).toBeNull();
    expect(document.querySelector("[data-rd-tarefas]")).toBeNull();
  });

  it("ligado: cabeçalho com Lista/Calendário, contagem em aberto e Nova tarefa", async () => {
    renderTela(true);
    await screen.findByText("Ligar para confirmar o contrato");
    const cabecalho = document.querySelector('[data-rd-tarefas="cabecalho"]') as HTMLElement;
    expect(within(cabecalho).getByRole("heading", { name: "Tarefas" })).toBeTruthy();
    expect(within(cabecalho).getByRole("button", { name: "Lista" })).toBeTruthy();
    expect(within(cabecalho).getByRole("button", { name: "Calendário" })).toBeTruthy();
    expect(within(cabecalho).getByText("3 tarefas em aberto")).toBeTruthy();
    expect(within(cabecalho).getByRole("button", { name: "Nova tarefa" })).toBeTruthy();
  });

  it("ligado: Minhas/Da equipe e chips com contagem; lista agrupada Atrasadas/Hoje/Próximas", async () => {
    renderTela(true);
    await screen.findByText("Ligar para confirmar o contrato");
    expect(screen.getByRole("button", { name: "Minhas" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Da equipe", pressed: true })).toBeTruthy();
    expect(screen.getByRole("button", { name: /^Todas\s*3$/, pressed: true })).toBeTruthy();
    expect(screen.getByRole("button", { name: /^Atrasadas\s*1$/ })).toBeTruthy();
    expect(screen.getByRole("button", { name: /^Hoje\s*1$/ })).toBeTruthy();
    expect(screen.getByRole("button", { name: /^Próximas\s*1$/ })).toBeTruthy();
    const grupos = screen.getAllByRole("region").map((r) => r.getAttribute("aria-label"));
    expect(grupos).toEqual(["Atrasadas", "Hoje", "Próximas"]);
    expect(screen.getByRole("link", { name: "Souza Imóveis" }).getAttribute("href")).toBe("/app/leads/l1");
    expect(screen.getAllByLabelText("Ana Paula Ramos").length).toBe(3);
  });

  it("ligado: a data da tarefa fica numa linha só", async () => {
    renderTela(true);
    await screen.findByText("Ligar para confirmar o contrato");
    const datas = document.querySelectorAll('[data-rd-tarefas="linha"] span.tabular-nums');
    expect(datas.length).toBeGreaterThan(0);
    datas.forEach((d) => expect(d.className).toContain("whitespace-nowrap"));
  });

  it("ligado: o chip filtra a lista sem nova busca", async () => {
    renderTela(true);
    await screen.findByText("Ligar para confirmar o contrato");
    const chamadas = fetchEspiao.mock.calls.length;
    fireEvent.click(screen.getByRole("button", { name: /^Hoje\s*1$/ }));
    expect(screen.queryByText("Ligar para confirmar o contrato")).toBeNull();
    expect(screen.getByText("Reunião de implantação")).toBeTruthy();
    expect(fetchEspiao.mock.calls.length).toBe(chamadas);
  });

  it("ligado: 'Minhas' busca assigned_to=me; 'Mostrar concluídas' busca sem aberto e mostra Concluídas", async () => {
    renderTela(true);
    await screen.findByText("Ligar para confirmar o contrato");
    fireEvent.click(screen.getByRole("button", { name: "Minhas" }));
    await waitFor(() => expect(String(fetchEspiao.mock.calls.at(-1)?.[0])).toContain("assigned_to=me"));
    fireEvent.click(screen.getByRole("button", { name: "Da equipe" }));
    fireEvent.click(screen.getByLabelText("Mostrar concluídas"));
    await screen.findByText("Contrato assinado");
    expect(String(fetchEspiao.mock.calls.at(-1)?.[0])).not.toContain("aberto=true");
    expect(screen.getByRole("region", { name: "Concluídas" })).toBeTruthy();
  });

  it("ligado: Situação, Responsável e Atualizar seguem alcançáveis em 'Mais filtros'", async () => {
    renderTela(true);
    await screen.findByText("Ligar para confirmar o contrato");
    const mais = document.querySelector('[data-rd-tarefas="mais-filtros"]') as HTMLElement;
    expect(within(mais).getByRole("combobox", { name: "Situação" })).toBeTruthy();
    expect(within(mais).getByRole("combobox", { name: "Responsável" })).toBeTruthy();
    expect(within(mais).getByRole("button", { name: "Atualizar", hidden: true })).toBeTruthy();
  });
});
