/**
 * FOLLOW-UPS NA ONDA 7 — igual ao protótipo v49 (FollowUps.dc.html): faixa informativa, cartões
 * de régua com selo Ligado/Desligado e interruptor, "Nova régua" no título. Desligado, a tela de
 * sempre (o retrato byte a byte vive em `redesign-onda4-ia.test.tsx`).
 *
 * Falta dado: Agente, "Começa quando", Tentativas e as métricas (Retomadas, Responderam, Pararam
 * no STOP) — a lista de réguas não traz o grafo nem contadores. Nada é inventado.
 * NÃO prova a aparência: jsdom não pinta.
 */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

const disable = vi.hoisted(() => ({ mutate: vi.fn() }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: vi.fn(), push: vi.fn(), replace: vi.fn() }),
}));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock("@/hooks/i18n/useT", () => ({ useT: () => (s: string) => s }));
vi.mock("@/hooks/i18n/useLocaleDeData", async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  useTagDeIdioma: () => "pt-BR",
}));
vi.mock("@/hooks/followup/useFollowupFlow", async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  useDisableFollowupFlow: () => ({ mutate: disable.mutate, isPending: false }),
}));

const ATIVA = { id: "f-1", name: "Retomar quem parou", status: "active", active_version_id: "v1", handoff_policy: "pause", updated_at: "2026-11-03T12:00:00Z" };
const RASCUNHO = { id: "f-2", name: "Cobrança sem retorno", status: "draft", active_version_id: null, handoff_policy: "pause", updated_at: "2026-11-03T12:00:00Z" };
const FLUXOS = [ATIVA, RASCUNHO];
vi.mock("@/hooks/followup/useFollowupFlows", async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  useFollowupFlows: () => ({ data: FLUXOS, isLoading: false, isError: false }),
}));

import { FlowsList } from "@/app/app/ai/followups/_components/FlowsList";
import { ProvedorDoRedesign } from "@/lib/redesign/contexto";

function montar(ligado: boolean) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false, enabled: false } } });
  const miolo = (
    <QueryClientProvider client={qc}>
      <FlowsList initialData={FLUXOS as never} canWrite />
    </QueryClientProvider>
  );
  return render(ligado ? <ProvedorDoRedesign ligado>{miolo}</ProvedorDoRedesign> : miolo);
}

afterEach(() => {
  cleanup();
  disable.mutate.mockReset();
});

describe("Follow-ups — onda 7", () => {
  it("desligado: 'Novo fluxo' na barra, selos de sempre, sem interruptor nem faixa", () => {
    const { container } = montar(false);
    expect(screen.getByText("Novo fluxo")).toBeTruthy();
    expect(screen.getByText("Ativo")).toBeTruthy();
    expect(container.querySelector("[role='switch']")).toBeNull();
    expect(container.querySelector("[data-rd-ia]")).toBeNull();
  });

  it("ligado: faixa informativa, selos Ligado/Rascunho e interruptor; a barra mantém modelos e importar", () => {
    const { container } = montar(true);
    expect(container.querySelector("[data-rd-ia='faixa-info']")?.textContent).toContain(
      "Uma régua é uma sequência de mensagens",
    );
    // "Nova régua" sobe para o título (página); aqui sai só o "Novo fluxo" duplicado.
    expect(screen.queryByText("Novo fluxo")).toBeNull();
    expect(screen.getByText("Começar de um modelo")).toBeTruthy();
    expect(screen.getByText("Importar fluxo")).toBeTruthy();

    expect(screen.getByText("Ligado")).toBeTruthy();
    expect(screen.getByText("Rascunho")).toBeTruthy();
    const ligada = screen.getByLabelText("Ligar ou desligar Retomar quem parou") as HTMLButtonElement;
    expect(ligada.getAttribute("aria-checked")).toBe("true");
    expect(ligada.disabled).toBe(false);
    // Régua que não está ativa só liga publicando no editor: o interruptor fica travado.
    expect((screen.getByLabelText("Ligar ou desligar Cobrança sem retorno") as HTMLButtonElement).disabled).toBe(true);
    // Renomear, duplicar, exportar e excluir seguem no rodapé do cartão.
    expect(screen.getAllByText("Renomear").length).toBe(2);
    expect(container.textContent).not.toContain("Retomadas");
  });

  it("ligado: desligar a régua chama a rota de desativar", () => {
    montar(true);
    fireEvent.click(screen.getByLabelText("Ligar ou desligar Retomar quem parou"));
    expect(disable.mutate).toHaveBeenCalledTimes(1);
  });
});
