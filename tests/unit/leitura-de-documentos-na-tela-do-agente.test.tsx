/**
 * A TELA da opção "Ler PDF e documentos que o cliente envia" (migration 1323): o editor
 * mostra o que está gravado, e reverter para uma versão que lê documentos avisa antes —
 * reverter publica na hora, e religaria a leitura sem ninguém notar.
 */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import "@testing-library/jest-dom/vitest";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn(), replace: vi.fn() }),
  usePathname: () => "/app/ai/agents/a1",
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn(), message: vi.fn() } }));

import { AgentForm } from "@/app/app/ai/agents/[id]/_components/AgentForm";
import { VersionHistory } from "@/app/app/ai/agents/[id]/_components/VersionHistory";

const PROMPT_BOM = "# QUEM VOCÊ É\n\nVocê é a Vitória, da recepção da Clínica Vitalis.";

const CREDENCIAIS = [
  { id: "11111111-1111-4111-8111-111111111111", provider: "anthropic", label: "chave", is_active: true },
];
const SESSOES = [{ id: "22222222-2222-4222-8222-222222222222", label: "WhatsApp", status: "WORKING" }];

const AGENTE = {
  id: "a1",
  organization_id: "org-1",
  name: "Vitoria",
  description: null,
  model: "claude-sonnet-5",
  system_prompt: PROMPT_BOM,
  is_active: false,
  is_default: false,
  config: {},
  guardrails: [],
  active_kb_version_id: null,
  kind: "mcp_agent",
  published_version_id: "v7",
  archived_at: null,
  created_at: "2026-01-01T00:00:00Z",
  updated_at: "2026-01-01T00:00:00Z",
};

function versao(n: number, status: string, le: boolean) {
  return {
    id: `v${n}`,
    organization_id: "org-1",
    agent_id: "a1",
    version_number: n,
    status,
    system_prompt: PROMPT_BOM,
    document_reading_enabled: le,
    provider: "anthropic",
    model: "claude-sonnet-5",
    credential_id: CREDENCIAIS[0]!.id,
    tool_ids: [],
    channel_session_id: SESSOES[0]!.id,
    max_steps: 10,
    token_budget: 50000,
    cost_budget_cents: 50,
    history_message_window: 20,
    history_token_window: 8000,
    handoff_keywords: [],
    handoff_tool_enabled: true,
    cases_enabled: true,
    split_messages: true,
    split_max_chars: 600,
    followup: { enabled: false, flow_pointer_ids: [] },
    operator_enabled: false,
    operator_model: null,
    operator_tool_ids: [],
    pipeline_ids: [],
    trigger_config: null,
    published_at: null,
    superseded_at: null,
    created_at: "2026-01-01T00:00:00Z",
    created_by: null,
  };
}


const comQuery = (filho: React.ReactElement) =>
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>{filho}</QueryClientProvider>,
  );

describe("o editor do agente", () => {
  it.each([true, false])("mostra a leitura como está gravada (%s) e deixa trocar", (le) => {
    const v = versao(1, "published", le);
    comQuery(
      <AgentForm
        mode="edit"
        agent={AGENTE as never}
        credentials={CREDENCIAIS as never}
        channelSessions={SESSOES as never}
        draft={null}
        published={v as never}
        base={v as never}
        draftObsoleto={null}
      />,
    );
    const chave = screen.getAllByRole("switch", { name: "Ler PDF e documentos que o cliente envia" })[0]!;
    expect(chave).toHaveAttribute("aria-checked", String(le));
    fireEvent.click(chave);
    expect(chave).toHaveAttribute("aria-checked", String(!le));
  });
});

describe("reverter uma versão", () => {
  beforeEach(() => document.body.replaceChildren());
  const abrir = (noAr: boolean, alvo: boolean, statusDaUltima = "published") => {
    comQuery(
      <VersionHistory agentId="a1" versions={[versao(1, "superseded", alvo), versao(2, statusDaUltima, noAr)] as never} />,
    );
    fireEvent.click(screen.getAllByRole("button", { name: /Reverter/ }).at(-1)!);
  };

  it("avisa quando a versão no ar não lê documentos e a escolhida lê", () => {
    abrir(false, true);
    expect(screen.getByTestId("aviso-religa-documentos")).toBeInTheDocument();
  });

  it("avisa também no agente pausado, que não tem versão no ar", () => {
    abrir(false, true, "superseded");
    expect(screen.getByTestId("aviso-religa-documentos")).toBeInTheDocument();
  });

  it.each([[true, true], [false, false], [true, false]])("não avisa à toa (no ar: %s, escolhida: %s)", (noAr, alvo) => {
    abrir(noAr, alvo);
    expect(screen.getByRole("alertdialog")).toBeInTheDocument();
    expect(screen.queryByTestId("aviso-religa-documentos")).toBeNull();
  });
});
