/**
 * DUAS PESSOAS NO MESMO NEGÓCIO: salvar grava só o que quem editou mexeu. O formulário mandava todos os
 * campos carregados na abertura e desfazia, sem aviso, o que outra pessoa gravou no intervalo.
 */
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { toast } from "sonner";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { EditLeadDialog } from "@/components/kanban/EditLeadDialog";
import { LeadFieldsForm } from "@/components/kanban/LeadFieldsForm";
import type { Lead } from "@/lib/types/leads";

const estado = vi.hoisted(() => ({
  editarLead: vi.fn(),
  /** O aviso de total que o bloco de produtos dá à ficha. */
  aoMudarTotal: null as ((total: number | null) => void) | null,
}));

vi.mock("@/hooks/auth/AuthProvider", () => ({
  useActiveOrg: () => ({ currency: "BRL", country: "BR", orgId: "org-1", role: "agent" }),
  usePermission: () => true,
}));
vi.mock("@/hooks/i18n/useT", () => ({ useT: () => (texto: string) => texto }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock("@/hooks/kanban/useUpdateLead", () => ({
  useEditLead: () => ({ mutateAsync: estado.editarLead, isPending: false }),
}));
vi.mock("@/hooks/leads/useVendasDoNegocio", () => ({ useVendasDoNegocio: () => ({ data: [] }) }));
vi.mock("@/hooks/leads/useItensDoNegocio", () => ({ useItensDoNegocio: () => ({ data: [] }) }));
vi.mock("@/components/kanban/EditorDeEtiquetasDoNegocio", () => ({ EditorDeEtiquetasDoNegocio: () => null }));
vi.mock("@/components/kanban/ItensDoNegocio", () => ({
  ItensDoNegocio: ({ onTotalChange }: { onTotalChange: (total: number | null) => void }) => {
    estado.aoMudarTotal = onTotalChange;
    return null;
  },
}));

const negocio: Lead = {
  id: "22222222-2222-4222-8222-222222222222",
  organization_id: "org-1",
  pipeline_id: "33333333-3333-4333-8333-333333333333",
  stage_id: "11111111-1111-4111-8111-111111111111",
  contact_id: "44444444-4444-4444-8444-444444444444",
  title: "Negócio de teste",
  description: null,
  status: "open",
  lost_reason: null,
  position_in_stage: 0,
  value_cents: 18_000,
  currency: "BRL",
  owner_user_id: null,
  owner_kind: null,
  owner_agent_id: null,
  assigned_at: null,
  last_activity_at: null,
  stage_changed_at: null,
  expected_close_date: null,
  closed_at: null,
  source: "manual",
  source_metadata: {},
  external_id: null,
  custom_fields: {},
  tags: [],
  created_at: "2026-11-20T12:00:00.000Z",
  updated_at: "2026-11-20T12:00:00.000Z",
  created_by_user_id: null,
};

beforeEach(() => {
  estado.editarLead.mockReset().mockResolvedValue({});
});

describe.each([
  { editor: "ficha", renderEditor: (lead: Lead, _close: (open: boolean) => void) => <LeadFieldsForm lead={lead} pipelineId={lead.pipeline_id} /> },
  { editor: "diálogo do funil", renderEditor: (lead: Lead, close: (open: boolean) => void) => <EditLeadDialog open onOpenChange={close} lead={lead} pipelineId={lead.pipeline_id} /> },
])("edição do negócio por mais de uma pessoa: $editor", ({ renderEditor }) => {
  const original: Lead = {
    ...negocio,
    description: "Original description",
    expected_close_date: "2026-12-30",
    recurring_value_cents: 50_000,
    recurring_period: "monthly",
    recurring_months: 12,
  };

  function change(label: string | RegExp, value: string) {
    fireEvent.change(screen.getByLabelText(label), { target: { value } });
  }

  function save() {
    fireEvent.click(screen.getByRole("button", { name: "Salvar" }));
  }

  it("o que não foi mexido acompanha o colega, e só o título editado é enviado", async () => {
    const close = vi.fn();
    const { rerender } = render(renderEditor(original, close));
    change("Título", "New title");
    rerender(renderEditor({
      ...original,
      description: "Updated by colleague",
      expected_close_date: "2027-01-15",
      value_cents: 45_000,
      recurring_value_cents: null,
      recurring_period: null,
      recurring_months: null,
    }, close));

    expect(screen.getByLabelText("Título")).toHaveValue("New title");
    expect(screen.getByLabelText("Descrição")).toHaveValue("Updated by colleague");
    expect(screen.getByLabelText("Fechamento previsto")).toHaveValue("2027-01-15");
    expect(screen.getByLabelText(/^Valor \(/)).toHaveValue("450,00");
    expect(screen.getByLabelText("Duração (meses)")).toHaveValue("");
    save();
    await waitFor(() => expect(estado.editarLead).toHaveBeenCalledTimes(1));
    expect(estado.editarLead.mock.calls[0]![0].patch).toEqual({ title: "New title" });
  });

  it("apagar um campo envia o vazio explícito", async () => {
    const close = vi.fn();
    render(renderEditor(original, close));
    change("Descrição", "");
    change("Fechamento previsto", "");
    change(/^Valor \(/, "");
    save();
    await waitFor(() => expect(estado.editarLead).toHaveBeenCalledTimes(1));
    expect(estado.editarLead.mock.calls[0]![0].patch).toEqual({ description: null, expected_close_date: null, value_cents: null });
  });

  it("mensalidade e duração são uma edição só", async () => {
    const close = vi.fn();
    const { rerender } = render(renderEditor(original, close));
    change("Duração (meses)", "24");
    rerender(renderEditor({ ...original, recurring_value_cents: null, recurring_period: null, recurring_months: null }, close));
    expect(screen.getByLabelText(/^Valor recorrente \(mensal\)/)).toHaveValue("500,00");
    expect(screen.getByLabelText("Duração (meses)")).toHaveValue("24");
    save();
    await waitFor(() => expect(estado.editarLead).toHaveBeenCalledTimes(1));
    expect(estado.editarLead.mock.calls[0]![0].patch).toEqual({
      recurring_value_cents: 50_000,
      recurring_period: "monthly",
      recurring_months: 24,
    });
  });

  it("não reenvia o que já salvou e mantém o que foi digitado durante o envio", async () => {
    let finish: (value: { data: Lead }) => void = () => {};
    estado.editarLead.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
    const close = vi.fn();
    const { rerender } = render(renderEditor(original, close));
    change("Título", "First save");
    save();
    await waitFor(() => expect(estado.editarLead).toHaveBeenCalledTimes(1));
    change("Descrição", "Next draft");
    rerender(renderEditor({ ...original, title: "First save", expected_close_date: "2027-01-15", updated_at: "2026-11-20T12:00:02.000Z" }, close));
    finish({ data: { ...original, title: "First save", updated_at: "2026-11-20T12:00:01.000Z" } });
    await waitFor(() => expect(screen.getByRole("button", { name: "Salvar" })).not.toBeDisabled());
    expect(close).not.toHaveBeenCalled();
    expect(screen.getByLabelText("Descrição")).toHaveValue("Next draft");
    expect(screen.getByLabelText("Fechamento previsto")).toHaveValue("2027-01-15");
    rerender(renderEditor({ ...original, title: "Changed again by colleague", expected_close_date: "2027-01-15", updated_at: "2026-11-20T12:00:03.000Z" }, close));
    expect(screen.getByLabelText("Título")).toHaveValue("Changed again by colleague");
    save();
    await waitFor(() => expect(estado.editarLead).toHaveBeenCalledTimes(2));
    expect(estado.editarLead.mock.calls[1]![0].patch).toEqual({ description: "Next draft" });
  });

  it("o segundo salvamento só leva o que mudou depois do primeiro", async () => {
    render(renderEditor(original, vi.fn()));
    change("Título", "First save");
    save();
    await waitFor(() => expect(estado.editarLead).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(screen.getByRole("button", { name: "Salvar" })).not.toBeDisabled());
    change("Descrição", "Second save");
    save();
    await waitFor(() => expect(estado.editarLead).toHaveBeenCalledTimes(2));
    expect(estado.editarLead.mock.calls[1]![0].patch).toEqual({ description: "Second save" });
    await waitFor(() => expect(screen.getByRole("button", { name: "Salvar" })).not.toBeDisabled());
    expect(screen.getByLabelText("Título")).toHaveValue("First save");
    save();
    await waitFor(() => expect(estado.editarLead).toHaveBeenCalledTimes(3));
    expect(estado.editarLead.mock.calls[2]![0].patch).toEqual({});
  });

  it("voltar ao valor antigo durante o envio conta como edição", async () => {
    let finish: (value: { data: Lead }) => void = () => {};
    estado.editarLead.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
    const close = vi.fn();
    const { rerender } = render(renderEditor(original, close));
    change("Título", "First save");
    save();
    await waitFor(() => expect(estado.editarLead).toHaveBeenCalledTimes(1));
    change("Título", original.title);
    const saved = { ...original, title: "First save" };
    rerender(renderEditor(saved, close));
    finish({ data: saved });
    await waitFor(() => expect(screen.getByRole("button", { name: "Salvar" })).not.toBeDisabled());
    expect(close).not.toHaveBeenCalled();
    expect(screen.getByLabelText("Título")).toHaveValue(original.title);
    save();
    await waitFor(() => expect(estado.editarLead).toHaveBeenCalledTimes(2));
    expect(estado.editarLead.mock.calls[1]![0].patch).toEqual({ title: original.title });
  });


  it("a resposta do salvamento já mostra o que o colega gravou", async () => {
    estado.editarLead.mockResolvedValueOnce({ data: {
      ...original, title: "New title", description: "Updated by colleague", updated_at: "2026-11-20T12:00:01.000Z",
    } });
    const close = vi.fn();
    const { rerender } = render(renderEditor(original, close));
    change("Título", "New title");
    save();
    await waitFor(() => expect(screen.getByRole("button", { name: "Salvar" })).not.toBeDisabled());
    expect(screen.getByLabelText("Descrição")).toHaveValue("Updated by colleague");
    // Leitura velha do cache não desfaz o que o servidor confirmou.
    rerender(renderEditor({ ...original }, close));
    expect(screen.getByLabelText("Título")).toHaveValue("New title");
    expect(screen.getByLabelText("Descrição")).toHaveValue("Updated by colleague");
    change("Fechamento previsto", "2027-01-15");
    save();
    await waitFor(() => expect(estado.editarLead).toHaveBeenCalledTimes(2));
    expect(estado.editarLead.mock.calls[1]![0].patch).toEqual({ expected_close_date: "2027-01-15" });
  });
});

it("ficha: a soma dos produtos que entra e sai do campo não conta como edição da pessoa", async () => {
  render(<LeadFieldsForm lead={negocio} pipelineId={negocio.pipeline_id} />);
  act(() => estado.aoMudarTotal!(51_000));
  expect(screen.getByLabelText(/^Valor \(/)).toHaveValue("510,00");
  act(() => estado.aoMudarTotal!(null));
  fireEvent.change(screen.getByLabelText("Título"), { target: { value: "Outro título" } });
  fireEvent.click(screen.getByRole("button", { name: "Salvar" }));
  await waitFor(() => expect(estado.editarLead).toHaveBeenCalledTimes(1));
  expect(estado.editarLead.mock.calls[0]![0].patch).toEqual({ title: "Outro título" });
});

it("quem desfaz o que digitou volta a ver o que o colega gravou", async () => {
  const { rerender } = render(<LeadFieldsForm lead={negocio} pipelineId={negocio.pipeline_id} />);
  const titulo = () => screen.getByLabelText("Título");
  fireEvent.change(titulo(), { target: { value: "Rascunho" } });
  const doColega = { ...negocio, title: "Do colega", updated_at: "2027-01-01T00:00:01.000Z" };
  rerender(<LeadFieldsForm lead={doColega} pipelineId={negocio.pipeline_id} />);
  expect(titulo()).toHaveValue("Rascunho");
  fireEvent.change(titulo(), { target: { value: negocio.title } });
  rerender(<LeadFieldsForm lead={{ ...doColega }} pipelineId={negocio.pipeline_id} />);
  expect(titulo()).toHaveValue("Do colega");
});

it("fechar o diálogo durante o envio não esconde que gravou", async () => {
  let concluir: (valor: { data: Lead }) => void = () => {};
  estado.editarLead.mockImplementationOnce(() => new Promise((resolve) => { concluir = resolve; }));
  const dialogo = (open: boolean) => (
    <EditLeadDialog open={open} onOpenChange={() => {}} lead={negocio} pipelineId={negocio.pipeline_id} />
  );
  const { rerender } = render(dialogo(true));
  fireEvent.change(screen.getByLabelText("Título"), { target: { value: "Outro" } });
  fireEvent.click(screen.getByRole("button", { name: "Salvar" }));
  await waitFor(() => expect(estado.editarLead).toHaveBeenCalledTimes(1));
  vi.mocked(toast.success).mockClear();
  rerender(dialogo(false));
  await act(async () => concluir({ data: { ...negocio, title: "Outro" } }));
  expect(toast.success).toHaveBeenCalledWith("Negócio atualizado");
});
