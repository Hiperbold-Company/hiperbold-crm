import { fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { FormularioDeTarefa } from "@/app/app/tasks/_components/FormularioDeTarefa";
import { applyFilters } from "@/lib/kanban/filters";
import { itensDoAtalho, modeloAceito, motivoDaRecusaDoModelo } from "@/lib/leads/atalhos-do-card";
import { camposDoFunil } from "@/lib/leads/campos-do-funil";
import type { Tarefa } from "@/lib/tarefas/tipos";
import type { Lead } from "@/lib/types/leads";

vi.mock("@/hooks/auth/AuthProvider", () => ({ useUser: () => ({ id: "eu" }), useRecebeAtendimento: () => true }));
vi.mock("@/hooks/inbox/useAssignableMembers", () => ({
  useAssignableMembers: () => ({ data: [] }),
}));

describe("atalhos do cartão", () => {
  const atalho = (url: string) => ({ rotulo: "Pedidos", icone: "link", url });

  it("sem o dado, o botão fica na faixa e diz o campo que falta", () => {
    expect(itensDoAtalho([atalho("https://erp.exemplo.com/?c={{erp_id}}")], {})).toEqual([
      expect.objectContaining({ disponivel: false, motivo: "dado", faltando: ["erp_id"] }),
    ]);
  });

  it("telefone preenchido e curto não é campo que falta", () => {
    expect(itensDoAtalho([atalho("tel:{{telefone}}")], { telefone: "123" })).toEqual([
      expect.objectContaining({ motivo: "invalido", faltando: [], invalidos: ["telefone"] }),
    ]);
  });

  it("recusa ao salvar o domínio sem ponto", () => {
    expect(modeloAceito("https://pedidos/lista")).toBe(false);
    expect(motivoDaRecusaDoModelo("https://pedidos/lista")).toBe("dominio_sem_ponto");
    expect(modeloAceito("https://pedidos.exemplo.com/lista")).toBe(true);
  });
});

describe("busca do funil nos campos personalizados", () => {
  const campos = camposDoFunil({
    fields: [
      { key: "codigo", label: "Código", type: "text" },
      { key: "canal", label: "Canal", type: "select", options: [{ value: "loja_online", label: "Loja online" }] },
      { key: "fatura", label: "Fatura", type: "number" },
    ],
  });
  const card = (id: string, custom_fields: Record<string, unknown>) =>
    ({ id, title: "Negócio", description: null, status: "open", tags: [], custom_fields }) as unknown as Lead;
  const leads = [card("a", { codigo: "TD-001" }), card("b", { canal: "loja_online" }), card("c", { fatura: "888" })];
  const buscar = (search: string) =>
    applyFilters(leads, { search }, { camposDoFunil: campos }).map((l) => l.id);

  it("acha pelo texto do campo e pelo rótulo da opção", () => {
    expect(buscar("td-001")).toEqual(["a"]);
    expect(buscar("loja online")).toEqual(["b"]);
    expect(buscar("888")).toEqual([]);
  });
});

describe("editar tarefa", () => {
  const tarefa = {
    id: "t",
    organization_id: "org",
    title: "Ligar",
    description: null,
    due_date: "2026-12-16T14:35:45.321Z",
    priority: "medium",
    status: "pending",
    lead_id: null,
    contact_id: null,
    assigned_to: null,
    recurrence: null,
    recurrence_source_id: null,
  } as unknown as Tarefa;

  async function salvar() {
    const aoSalvar = vi.fn().mockResolvedValue(undefined);
    render(
      <FormularioDeTarefa
        aberto
        tarefa={tarefa}
        leadId="negocio-da-tela"
        contactId="contato-da-tela"
        aoSalvar={aoSalvar}
        aoMudarAbertura={vi.fn()}
      />,
    );
    return { aoSalvar, gravar: () => userEvent.click(screen.getByRole("button", { name: "Salvar" })) };
  }

  it("manda só o título: não reabre, não vincula e não mexe no prazo", async () => {
    const { aoSalvar, gravar } = await salvar();
    fireEvent.change(screen.getByLabelText("O que precisa ser feito"), { target: { value: "Retornar" } });
    await gravar();
    expect(aoSalvar).toHaveBeenCalledWith({ title: "Retornar" });
  });

  it("sem mudança não chama o servidor", async () => {
    const { aoSalvar, gravar } = await salvar();
    await gravar();
    expect(aoSalvar).not.toHaveBeenCalled();
  });
});
