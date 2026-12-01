/**
 * PLANOS DE TAREFA NA ONDA 7 — igual ao protótipo v49 (PlanosTarefa.dc.html):
 * sem o resumo em cartões, "N de N planos" na linha da busca, botão "Novo plano
 * de tarefa" e tabela com Nome e Tarefas. Desligado, a tela de sempre.
 *
 * Funil, Rodando em e Status (e as pílulas por status) ficam de fora: o plano
 * gravado em `settings.task_plans` não tem esses dados.
 *
 * NÃO prova a aparência: jsdom não pinta.
 */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ProvedorDoRedesign } from "@/lib/redesign/contexto";

const apiGet = vi.hoisted(() => vi.fn());
vi.mock("@/lib/api/client", () => ({
  apiClient: { get: apiGet, patch: vi.fn(), post: vi.fn() },
}));
vi.mock("next/link", () => ({
  default: ({ href, children, ...r }: { href: string; children: ReactNode }) => (
    <a href={href} {...r}>
      {children}
    </a>
  ),
}));
vi.mock("@/hooks/inbox/useAssignableMembers", () => ({ useAssignableMembers: () => ({ data: [] }) }));

import { PlanosDeTarefa } from "@/app/app/tasks/planos/_client";

const passo = { ordem: 1, titulo: "Ligar", descricao: null, vence_em_dias: 1, prioridade: "medium", atribuir_a: "dono_do_lead" };
const PLANOS = {
  data: {
    planos: [
      { id: "p1", nome: "Proposta enviada", descricao: "Acompanhar a proposta", passos: [passo, { ...passo, ordem: 2 }] },
      { id: "p2", nome: "Pós-venda", descricao: null, passos: [passo] },
    ],
  },
};

function envolver(ligado: boolean) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const miolo = (
    <QueryClientProvider client={qc}>
      <PlanosDeTarefa />
    </QueryClientProvider>
  );
  return render(ligado ? <ProvedorDoRedesign ligado>{miolo}</ProvedorDoRedesign> : miolo);
}

beforeEach(() => {
  apiGet.mockReset();
  apiGet.mockResolvedValue(PLANOS);
});
afterEach(cleanup);

describe("Planos de tarefa — onda 7", () => {
  it("desligado: a tela de sempre (cartões, botão 'Novo plano', sem tabela nem contador)", async () => {
    envolver(false);
    await screen.findByText("Proposta enviada");
    expect(screen.getByRole("button", { name: "Novo plano" })).toBeTruthy();
    expect(screen.queryByRole("table")).toBeNull();
    expect(screen.queryByText(/de 2 planos/)).toBeNull();
    expect(document.querySelector("[data-rd-planos]")).toBeNull();
  });

  it("ligado: sem resumo em cartões, subtítulo e botão do protótipo, colunas Nome, Tarefas, Funil, Rodando em e Status", async () => {
    envolver(true);
    await screen.findByText("Proposta enviada");
    expect(screen.queryByRole("list", { name: /resumo/i })).toBeNull();
    expect(screen.getByText("Sequências de tarefas para montar uma vez e aplicar a cada negócio.")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Novo plano de tarefa" })).toBeTruthy();
    expect(screen.getAllByRole("columnheader").map((c) => c.textContent)).toEqual([
      "Nome",
      "Tarefas",
      "Funil",
      "Rodando em",
      "Status",
    ]);
  });

  it("ligado: o contador acompanha a busca ('2 de 2' → '1 de 2')", async () => {
    envolver(true);
    await screen.findByText("Proposta enviada");
    expect(screen.getByText("2 de 2 planos")).toBeTruthy();
    fireEvent.change(screen.getByRole("searchbox"), { target: { value: "pós" } });
    expect(screen.getByText("1 de 2 planos")).toBeTruthy();
  });

  it("ligado: Editar e Excluir seguem alcançáveis no painel da linha", async () => {
    envolver(true);
    fireEvent.click(await screen.findByText("Proposta enviada"));
    expect(screen.getByRole("dialog")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Editar" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Excluir" })).toBeTruthy();
  });
});
