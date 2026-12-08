/**
 * O EDITOR DE ETIQUETAS DENTRO DO FORMULÁRIO DO NEGÓCIO NÃO SUBMETE O FORMULÁRIO (#3021).
 *
 * O `ContactTagsEditor` nasceu fora de `<form>` (Inbox). No funil ele mora
 * DENTRO do "Editar negócio" e do formulário do dossiê, e um `<button>` sem `type`
 * dentro de `<form>` é `submit`: o "+" gravava a etiqueta E salvava os outros
 * campos (2 PATCH, e o diálogo fechava), e ainda virava o botão padrão do
 * formulário — desabilitado com o rascunho vazio, o Enter no Título parava de
 * salvar. Os três casos abaixo ficam vermelhos sem `type="button"` no "+".
 */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@/hooks/auth/AuthProvider", () => ({
  useActiveOrg: () => ({ orgId: "org-1", currency: "BRL" }),
  useAuth: () => ({ activeOrg: { orgId: "org-1", role: "agent" } }),
  // `agent` registra itens do negócio (`lead.items.edit` → negocios.registrar).
  usePermission: () => true,
}));
vi.mock("@/hooks/i18n/useT", () => ({ useT: () => (s: string) => s }));
const api = vi.hoisted(() => ({
  get: vi.fn(async () => ({ data: [] })),
  post: vi.fn(async () => ({ data: {} })),
  patch: vi.fn(async () => ({ data: {} })),
}));
vi.mock("@/lib/api/client", () => ({ apiClient: api }));
vi.mock("sonner", () => ({ toast: { error: vi.fn(), success: vi.fn(), warning: vi.fn() } }));

import { EditLeadDialog } from "@/components/kanban/EditLeadDialog";
import { LeadFieldsForm } from "@/components/kanban/LeadFieldsForm";

const LEAD = {
  id: "l-1", title: "Pacote Lisboa", description: null, value_cents: null, currency: "BRL",
  tags: [], expected_close_date: null, custom_fields: {},
} as never;

function montar(ui: React.ReactElement) {
  const c = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  return render(<QueryClientProvider client={c}>{ui}</QueryClientProvider>);
}
afterEach(() => { cleanup(); api.patch.mockClear(); });

const corpos = () => api.patch.mock.calls.map((c) => (c as unknown[])[1]);

describe("o + do editor de etiquetas dentro do formulario do negocio (#3021)", () => {
  it("EditLeadDialog: clicar + grava so a etiqueta; nao salva nem fecha o formulario", async () => {
    const onOpenChange = vi.fn();
    montar(<EditLeadDialog open onOpenChange={onOpenChange} lead={LEAD} pipelineId="p-1" />);
    const u = userEvent.setup();
    await u.type(screen.getByLabelText("Adicionar tag ao negócio"), "vip");
    // Hiperbold: o "+" do editor é o "Criar etiqueta" do `SeletorDeEtiquetas`.
    await u.click(await screen.findByRole("button", { name: /Criar etiqueta/ }));
    await waitFor(() => expect(api.patch).toHaveBeenCalled());
    await new Promise((r) => setTimeout(r, 100));
    expect(corpos()).toEqual([{ tags: ["vip"] }]);
    expect(onOpenChange).not.toHaveBeenCalledWith(false);
  });

  it("LeadFieldsForm (dossie): clicar + grava so a etiqueta; nao dispara o Salvar", async () => {
    const onSaved = vi.fn();
    montar(<LeadFieldsForm lead={LEAD} pipelineId="p-1" onSaved={onSaved} />);
    const u = userEvent.setup();
    await u.type(screen.getByLabelText("Adicionar tag ao negócio"), "vip");
    // Hiperbold: o "+" do editor é o "Criar etiqueta" do `SeletorDeEtiquetas`.
    await u.click(await screen.findByRole("button", { name: /Criar etiqueta/ }));
    await waitFor(() => expect(api.patch).toHaveBeenCalled());
    await new Promise((r) => setTimeout(r, 100));
    expect(corpos()).toEqual([{ tags: ["vip"] }]);
    expect(onSaved).not.toHaveBeenCalled();
  });

  it("EditLeadDialog: Enter no titulo continua salvando o formulario", async () => {
    montar(<EditLeadDialog open onOpenChange={vi.fn()} lead={LEAD} pipelineId="p-1" />);
    const u = userEvent.setup();
    const titulo = screen.getByLabelText("Título");
    await u.clear(titulo);
    await u.type(titulo, "Pacote Porto{Enter}");
    await waitFor(() => expect(api.patch).toHaveBeenCalled(), { timeout: 2000 });
    expect(corpos()[0]).toMatchObject({ title: "Pacote Porto" });
  });
});

/**
 * Negócio COM contato: o editor mostra e edita as etiquetas do CONTATO, partindo
 * das do contato (`contact_tags`, que o quadro manda) — nunca da lista efetiva —,
 * mas GRAVA pela rota do NEGÓCIO com a DIFERENÇA (`tags_adicionar` /
 * `tags_remover`). É o que faz a escrita emitir `lead.tag_added`: as automações
 * "Tag adicionada › Negócio" disparam (regressão da 2a, consertada na 2c).
 */
describe("negócio com contato: o editor do formulário edita o CONTATO pela rota do negócio", () => {
  const urls = () => api.patch.mock.calls.map((c) => String((c as unknown[])[0]));

  it.each([
    ["EditLeadDialog", (lead: never) => <EditLeadDialog open onOpenChange={vi.fn()} lead={lead} pipelineId="p-1" />],
    ["LeadFieldsForm", (lead: never) => <LeadFieldsForm lead={lead} pipelineId="p-1" />],
  ])("%s: com contact_tags, grava em /leads/{id} só a diferença (a nova)", async (_n, ui) => {
    const lead = {
      ...(LEAD as object),
      contact_id: "c-1",
      tags: ["vip", "do-negocio"],
      tags_do_negocio: ["do-negocio"],
      contact_tags: ["vip"],
    } as never;
    montar(ui(lead));
    const u = userEvent.setup();
    expect(screen.getByText("Tags do contato")).toBeTruthy();
    await u.type(screen.getByLabelText("Adicionar tag ao contato"), "quente");
    await u.click(await screen.findByRole("button", { name: /Criar etiqueta/ }));
    await waitFor(() => expect(api.patch).toHaveBeenCalled());
    expect(urls()).toEqual(["/api/v1/leads/l-1"]);
    expect(corpos()).toEqual([{ tags_adicionar: ["quente"], tags_remover: [] }]);
  });

  it("sem contact_tags (a Lista, ou outra tela fora do quadro): LÊ o contato e grava só a diferença, nunca uma lista inteira", async () => {
    // A coluna crua do negócio (o que a Lista do funil entregava em `tags`): partir
    // dela pelo PATCH do negócio tiraria do contato o "vip" que ela não tem.
    const lead = { ...(LEAD as object), contact_id: "c-1", tags: ["do-negocio"] } as never;
    api.get.mockImplementation((async (url: string) =>
      url === "/api/v1/contacts/c-1" ? { data: { id: "c-1", tags: ["vip"] } } : { data: [] }) as never);
    montar(<LeadFieldsForm lead={lead} pipelineId="p-1" />);
    const u = userEvent.setup();
    expect(screen.getByText("Tags do contato")).toBeTruthy();
    await u.type(await screen.findByLabelText("Adicionar tag ao contato"), "quente");
    await u.click(await screen.findByRole("button", { name: /Criar etiqueta/ }));
    await waitFor(() => expect(api.patch).toHaveBeenCalled());
    expect(urls()).toEqual(["/api/v1/leads/l-1"]);
    expect(corpos()).toEqual([{ tags_adicionar: ["quente"], tags_remover: [] }]);
    expect(screen.queryByLabelText("Adicionar tag ao negócio")).toBeNull();
    api.get.mockImplementation((async () => ({ data: [] })) as never);
  });
});

describe("diferencaDeEtiquetas — o que o editor manda", () => {
  it("pela chave normalizada: caixa diferente não vira troca", async () => {
    const { diferencaDeEtiquetas } = await import("@/components/inbox/ContactTagsEditor");
    expect(diferencaDeEtiquetas(["VIP", "frio"], ["vip", "quente"])).toEqual({
      tags_adicionar: ["quente"],
      tags_remover: ["frio"],
    });
  });
});
