/**
 * O item "Registrar venda" do menu do cartão segue a função opcional da empresa (Configurações › Recursos
 * opcionais): só aparece com ela ligada E com a permissão. A ficha é coberta em `LeadDossier.test.tsx`.
 */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { KanbanCardActions } from "@/components/kanban/KanbanCardActions";
import type { ActiveOrg } from "@/lib/auth/types";
import type { Lead } from "@/lib/types/leads";

const sessao = vi.hoisted(() => ({ org: null as unknown, podeEditar: true }));

vi.mock("@/lib/api/client", () => ({ apiClient: { post: vi.fn(), get: vi.fn(async () => ({ data: [] })), patch: vi.fn() } }));
vi.mock("sonner", () => ({ toast: { error: vi.fn(), success: vi.fn(), warning: vi.fn() } }));
vi.mock("@/hooks/auth/AuthProvider", () => ({
  useActiveOrg: () => sessao.org,
  useFusoDaOrganizacao: () => "America/Sao_Paulo",
  usePermission: (chave: string) => (chave === "lead.items.edit" ? sessao.podeEditar : true),
}));

const org = (extra: Partial<ActiveOrg>) => ({ orgId: "o1", role: "agent", currency: "BRL", ...extra });
const LEAD = { id: "l-1", title: "Plano", status: "open", currency: "BRL", owner_user_id: null, owner_agent_id: null };

async function abrirMenu(lead: Partial<Lead> = {}) {
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <KanbanCardActions lead={{ ...LEAD, ...lead } as unknown as Lead} pipelineId="p-1" />
    </QueryClientProvider>,
  );
  await userEvent.click(screen.getByRole("button", { name: "Ações do negócio" }));
  // O menu abriu: sem isto, a ausência do item seria vacuidade.
  await screen.findByRole("menuitem", { name: "Editar" });
}

describe("Registrar venda no menu do cartão", () => {
  it("ligada: o item aparece e abre a janela", async () => {
    Object.assign(sessao, { org: org({ registrar_venda: true }), podeEditar: true });
    await abrirMenu();
    await userEvent.click(screen.getByTestId("card-registrar-venda"));
    expect(await screen.findByTestId("registrar-venda")).toBeTruthy();
  });

  it.each([
    ["desligada", { registrar_venda: false }, {}],
    ["nunca mexida", {}, {}],
    ["desligada, em negócio que já tem venda", { registrar_venda: false }, { valor_pelas_vendas: true }],
  ])("%s: o item não aparece", async (_nome, daEmpresa, lead) => {
    Object.assign(sessao, { org: org(daEmpresa), podeEditar: true });
    await abrirMenu(lead);
    expect(screen.queryByTestId("card-registrar-venda")).toBeNull();
    expect(screen.getByRole("menuitem", { name: "Marcar como ganho" })).toBeTruthy();
  });

  it("ligada, mas sem a permissão: não aparece", async () => {
    Object.assign(sessao, { org: org({ registrar_venda: true }), podeEditar: false });
    await abrirMenu();
    expect(screen.queryByTestId("card-registrar-venda")).toBeNull();
  });
});
