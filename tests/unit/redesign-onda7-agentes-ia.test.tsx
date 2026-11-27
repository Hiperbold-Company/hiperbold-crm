/**
 * AGENTES DE IA NA ONDA 7 — igual ao protótipo v49 (AgentesIA.dc.html): botão "Novo agente",
 * chips Todos/Ligados/Desligados/Arquivados com contagem, "N agentes na lista" e cartão com
 * selo Ligado/Desligado + interruptor. Desligado, a tela de sempre (o retrato byte a byte vive
 * em `redesign-onda4-ia.test.tsx`).
 *
 * Falta dado: "conversas atendidas no mês" e o número do agente — não existem na lista.
 * NÃO prova a aparência: jsdom não pinta.
 */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

const acoes = vi.hoisted(() => ({ pause: vi.fn(), unpause: vi.fn() }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: vi.fn(), push: vi.fn(), replace: vi.fn() }),
}));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock("@/hooks/i18n/useT", () => ({ useT: () => (s: string) => s }));
vi.mock("@/app/app/ai/agents/_actions", () => ({
  pauseAgentAction: acoes.pause,
  unpauseAgentAction: acoes.unpause,
  archiveAgentAction: vi.fn(),
  duplicateAgentAction: vi.fn(),
}));

const base = {
  organization_id: "org-1",
  system_prompt: "",
  is_active: true,
  config: {},
  guardrails: null,
  active_kb_version_id: null,
  kind: "mcp_agent",
  priority: 1,
  paused_at: null,
  archived_at: null,
  versao_publicada: null,
  versoes_rascunho: [],
  model: "claude-sonnet-4-6",
  created_at: "2026-11-01T12:00:00Z",
  updated_at: "2026-11-01T12:00:00Z",
};
const NO_AR = { ...base, id: "a-1", name: "Atendimento de vendas", description: "Responde dúvidas", is_default: false, published_version_id: "v-1" };
const PARADO = { ...base, id: "a-2", name: "Cobrança amigável", description: null, is_default: false, published_version_id: null };
const ARQUIVADO = { ...base, id: "a-3", name: "Antigo", description: null, is_default: false, published_version_id: "v-9", archived_at: "2026-11-02T12:00:00Z" };
const AGENTES = [NO_AR, PARADO, ARQUIVADO];

vi.mock("@/hooks/ai/useAgents", async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  useAgentsList: () => ({ data: AGENTES, isLoading: false, isError: false }),
}));

import { AgentsList } from "@/app/app/ai/agents/_components/AgentsList";
import { ProvedorDoRedesign } from "@/lib/redesign/contexto";

function montar(ligado: boolean) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false, enabled: false } } });
  const miolo = (
    <QueryClientProvider client={qc}>
      <AgentsList initialData={AGENTES as never} canWrite />
    </QueryClientProvider>
  );
  return render(ligado ? <ProvedorDoRedesign ligado>{miolo}</ProvedorDoRedesign> : miolo);
}

afterEach(() => {
  cleanup();
  acoes.pause.mockReset();
  acoes.unpause.mockReset();
});

describe("Agentes de IA — onda 7", () => {
  it("desligado: 'Criar novo', filtros de sempre, sem interruptor nem marca do redesign", () => {
    const { container } = montar(false);
    expect(screen.getByText("Criar novo")).toBeTruthy();
    expect(screen.queryByText("Novo agente")).toBeNull();
    expect(screen.getByLabelText("Filtrar por status")).toBeTruthy();
    expect(container.querySelector("[role='switch']")).toBeNull();
    expect(container.querySelector("[data-rd-ia]")).toBeNull();
  });

  it("ligado: botão, chips com contagem, contador e cartões com selo e interruptor", () => {
    const { container } = montar(true);
    expect(screen.getByText("Novo agente")).toBeTruthy();
    expect(screen.queryByText("Criar novo")).toBeNull();

    const chips = container.querySelector("[data-rd-ia='chips']") as HTMLElement;
    expect(within(chips).getByText("Todos · 2")).toBeTruthy();
    expect(within(chips).getByText("Ligados · 1")).toBeTruthy();
    expect(within(chips).getByText("Desligados · 1")).toBeTruthy();
    expect(within(chips).getByText("Arquivados · 1")).toBeTruthy();
    expect(container.querySelector("[data-rd-ia='contador']")?.textContent).toBe("2 agentes na lista");

    const noAr = screen.getByLabelText("Ligar ou desligar Atendimento de vendas");
    expect(noAr.getAttribute("role")).toBe("switch");
    expect(noAr.getAttribute("aria-checked")).toBe("true");
    expect(screen.getByText("Ligado")).toBeTruthy();
    expect(screen.getByText("Desligado")).toBeTruthy();
    // Sem versão publicada o interruptor não mente: fica travado.
    expect((screen.getByLabelText("Ligar ou desligar Cobrança amigável") as HTMLButtonElement).disabled).toBe(true);
    // O que não existe nos dados não é inventado.
    expect(container.textContent).not.toContain("conversas atendidas");
    // As ações raras seguem a um clique (menu "...") e o editor, no rodapé.
    expect(screen.getAllByLabelText("Menu de ações").length).toBe(2);
    expect(screen.getAllByText("Editar").length).toBe(2);
  });

  it("ligado: o chip filtra e o interruptor pausa pela mesma ação do menu", () => {
    const { container } = montar(true);
    fireEvent.click(screen.getByText("Desligados · 1"));
    expect(screen.queryByText("Atendimento de vendas")).toBeNull();
    expect(screen.getByText("Cobrança amigável")).toBeTruthy();
    expect(container.querySelector("[data-rd-ia='contador']")?.textContent).toBe("1 agente na lista");

    fireEvent.click(screen.getByText("Arquivados · 1"));
    expect(screen.getByText("Antigo")).toBeTruthy();

    fireEvent.click(screen.getByText("Todos · 2"));
    acoes.pause.mockResolvedValue({ ok: true });
    fireEvent.click(screen.getByLabelText("Ligar ou desligar Atendimento de vendas"));
    expect(acoes.pause).toHaveBeenCalledWith("a-1");
  });
});
