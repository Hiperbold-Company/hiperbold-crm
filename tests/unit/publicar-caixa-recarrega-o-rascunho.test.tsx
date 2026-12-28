/**
 * O servidor recusou porque o rascunho mudou com a caixa aberta: ela fica aberta,
 * busca o conteúdo novo, mostra-o, e o formulário passa a tê-lo. Sem esse último
 * passo, o texto antigo ficaria como alteração pendente e salvar o regravaria.
 */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import "@testing-library/jest-dom/vitest";

const ORG = "33333333-3333-4333-8333-333333333333";
const AGENTE = "44444444-4444-4444-8444-444444444444";
const CANAL = "22222222-2222-4222-8222-222222222222";

const { publicar, refresh } = vi.hoisted(() => ({ publicar: vi.fn(), refresh: vi.fn() }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), refresh, replace: vi.fn() }),
  usePathname: () => `/app/ai/agents/${AGENTE}`,
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn(), message: vi.fn() } }));
vi.mock("@/app/app/ai/agents/[id]/_actions", () => ({
  saveAgentDraftAction: vi.fn(),
  publishAgentAction: publicar,
  createMcpAgentAction: vi.fn(),
}));

import { AgentForm } from "@/app/app/ai/agents/[id]/_components/AgentForm";
import { impressaoDaVersao } from "@/lib/ai/agents/impressao-da-versao";

const AGENTE_ROW = {
  id: AGENTE,
  organization_id: ORG,
  name: "Sofia",
  description: "assistente do consultório",
  priority: 0,
  model: "claude-sonnet-5",
  system_prompt: "x",
  is_active: true,
  is_default: false,
  config: {},
  guardrails: [],
  active_kb_version_id: null,
  kind: "mcp_agent",
  published_version_id: null,
  archived_at: null,
  created_at: "2026-01-01T00:00:00Z",
  updated_at: "2026-01-01T00:00:00Z",
};

const RASCUNHO = {
  id: "v1",
  organization_id: ORG,
  agent_id: AGENTE,
  version_number: 1,
  status: "draft",
  system_prompt: "Você é a Sofia, assistente do consultório. Atenda com acolhimento.",
  // A chave da instalação sai pela OpenRouter (20/10/2026): é o único par sem credencial própria.
  provider: "openrouter",
  model: "openai/gpt-6-luna",
  credential_id: null,
  tool_ids: [],
  channel_session_id: CANAL,
  max_steps: 10,
  token_budget: 50000,
  cost_budget_cents: 50,
  history_message_window: 20,
  history_token_window: 8000,
  handoff_keywords: [],
  handoff_tool_enabled: true,
  cases_enabled: false,
  split_messages: false,
  split_max_chars: 600,
  followup: { enabled: false, flow_pointer_ids: [] },
  operator_enabled: false,
  operator_model: null,
  operator_tool_ids: [],
  pipeline_ids: [],
  knowledge_source_ids: [],
  trigger_config: null,
  published_at: null,
  superseded_at: null,
  created_at: "2026-01-01T00:00:00Z",
  created_by: null,
};

const NOVO = { ...RASCUNHO, system_prompt: "Texto que outra pessoa gravou nesse meio-tempo." };

function editor(versao: typeof RASCUNHO, qc: QueryClient, noAr: typeof RASCUNHO | null = null) {
  return (
    <QueryClientProvider client={qc}>
      <AgentForm
        mode="edit"
        agent={AGENTE_ROW as never}
        credentials={[] as never}
        provedoresDaInstalacao={["openrouter"]}
        channelSessions={[{ id: CANAL, display_name: "Recepção", status: "WORKING" }] as never}
        draft={versao as never}
        published={noAr as never}
        base={versao as never}
        draftObsoleto={null}
        impressaoDoRascunho={impressaoDaVersao(versao)}
      />
    </QueryClientProvider>
  );
}

beforeEach(() => vi.clearAllMocks());

it("recusa: a caixa segue aberta com o conteúdo novo, e a segunda confirmação envia a impressão nova", async () => {
  publicar
    .mockResolvedValueOnce({ ok: false, error: "rascunho_mudou" })
    .mockResolvedValueOnce({ ok: true, data: { version_id: "v1", previous_version_id: null } });
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const { rerender } = render(editor(RASCUNHO, qc));

  fireEvent.click(screen.getByRole("button", { name: /publicar/i }));
  const caixa = await screen.findByRole("alertdialog");
  fireEvent.click(within(caixa).getByRole("button", { name: /publicar v1/i }));

  await waitFor(() => expect(refresh).toHaveBeenCalled());
  expect(publicar).toHaveBeenLastCalledWith(AGENTE, "v1", impressaoDaVersao(RASCUNHO), null);
  expect(await screen.findByTestId("rascunho-mudou")).toBeInTheDocument();

  rerender(editor(NOVO, qc));
  expect(screen.getByTestId("o-que-muda")).toHaveTextContent(NOVO.system_prompt);
  expect(screen.getByDisplayValue(NOVO.system_prompt), "o formulário ficou com o texto antigo").toBeInTheDocument();

  fireEvent.click(within(screen.getByRole("alertdialog")).getByRole("button", { name: /publicar v1/i }));
  await waitFor(() => expect(publicar).toHaveBeenCalledTimes(2));
  expect(publicar).toHaveBeenLastCalledWith(AGENTE, "v1", impressaoDaVersao(NOVO), null);
  await waitFor(() => expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument());
});

const abrir = async () => {
  fireEvent.click(screen.getByRole("button", { name: /publicar/i }));
  await screen.findByRole("alertdialog");
};
const cliente = () => new QueryClient({ defaultOptions: { queries: { retry: false } } });

it("a página se atualizou sozinha com a caixa aberta: avisa, sem ninguém ter tentado publicar", async () => {
  const qc = cliente();
  const { rerender } = render(editor(RASCUNHO, qc));
  await abrir();
  // Refresh que não mudou nada não alarma.
  rerender(editor({ ...RASCUNHO }, qc));
  expect(screen.queryByTestId("rascunho-mudou")).not.toBeInTheDocument();

  rerender(editor(NOVO, qc));
  expect(screen.getByTestId("rascunho-mudou")).toBeInTheDocument();
  expect(screen.getByDisplayValue(NOVO.system_prompt)).toBeInTheDocument();
  expect(publicar).not.toHaveBeenCalled();
});

it("a versão no ar mudou com a caixa aberta: avisa, e publica dizendo a nova", async () => {
  publicar.mockResolvedValueOnce({ ok: true, data: { version_id: "v1", previous_version_id: "no-ar" } });
  const qc = cliente();
  const { rerender } = render(editor(RASCUNHO, qc));
  await abrir();
  rerender(editor(RASCUNHO, qc, { ...RASCUNHO, id: "no-ar", version_number: 0, status: "published" }));
  expect(screen.getByTestId("rascunho-mudou")).toBeInTheDocument();
  fireEvent.click(within(screen.getByRole("alertdialog")).getByRole("button", { name: /publicar v1/i }));
  await waitFor(() => expect(publicar).toHaveBeenCalledWith(AGENTE, "v1", impressaoDaVersao(RASCUNHO), "no-ar"));
});

it("recusa por versão no ar: a caixa também fica aberta e recarrega", async () => {
  publicar.mockResolvedValueOnce({ ok: false, error: "versao_no_ar_mudou" });
  render(editor(RASCUNHO, cliente()));
  await abrir();
  fireEvent.click(within(screen.getByRole("alertdialog")).getByRole("button", { name: /publicar v1/i }));
  await waitFor(() => expect(refresh).toHaveBeenCalled());
  expect(screen.getByTestId("rascunho-mudou")).toBeInTheDocument();
});
