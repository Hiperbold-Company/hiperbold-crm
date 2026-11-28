/**
 * O cartão só ganha as linhas novas quando a página entrega o resumo (que ela só
 * calcula com o redesign ligado). Sem resumo, o cartão do redesign e o do v1 saem
 * como eram: nenhum "Agente", "Começa quando" ou número a mais.
 */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { ProvedorDoRedesign } from "@/lib/redesign/contexto";
import type * as HookDeFluxos from "@/hooks/followup/useFollowupFlows";
import type { ResumoDaRegua } from "@/lib/followup/resumo-das-reguas";

import { FlowsList } from "./FlowsList";

const flow = {
  id: "10000000-0000-4000-8000-000000000001",
  name: "Retomar orçamento",
  status: "active" as const,
  active_version_id: "20000000-0000-4000-8000-000000000001",
  handoff_policy: "pause",
  updated_at: "2026-11-20T10:00:00Z",
};

vi.mock("@/hooks/followup/useFollowupFlows", async (importOriginal) => ({
  ...(await importOriginal<typeof HookDeFluxos>()),
  useFollowupFlows: () => ({ data: [flow] }),
}));

const resumo: ResumoDaRegua = {
  gatilho: "Quando o cliente fica sem responder por 2 h",
  tentativas: 3,
  agentes: ["Clara"],
  retomadas: 12,
  responderam: 5,
  pararam: 1,
};

function montar(ligado: boolean, resumos?: Record<string, ResumoDaRegua>) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <ProvedorDoRedesign ligado={ligado}>
        <FlowsList initialData={[flow]} canWrite={false} resumos={resumos} />
      </ProvedorDoRedesign>
    </QueryClientProvider>,
  );
}

describe("FlowsList: resumo da régua no redesign", () => {
  it("mostra agente, gatilho, tentativas e as três contagens", () => {
    montar(true, { [flow.id]: resumo });
    expect(screen.getByText("Clara")).toBeTruthy();
    expect(screen.getByText(resumo.gatilho!)).toBeTruthy();
    expect(screen.getByTestId("regua-retomadas").textContent).toBe("12");
    expect(screen.getByTestId("regua-responderam").textContent).toBe("5");
    expect(screen.getByTestId("regua-pararam").textContent).toBe("1");
    expect(screen.getByText("Tentativas:")).toBeTruthy();
  });

  it("omite a linha que não tem dado verdadeiro", () => {
    montar(true, { [flow.id]: { ...resumo, agentes: [], gatilho: null, tentativas: null } });
    expect(screen.queryByText("Agente:")).toBeNull();
    expect(screen.queryByText("Começa quando:")).toBeNull();
    expect(screen.queryByText("Tentativas:")).toBeNull();
  });

  it("sem resumo (redesign desligado ou página sem dado), nada a mais aparece", () => {
    for (const ligado of [true, false]) {
      const { unmount } = montar(ligado, undefined);
      expect(screen.queryByText("Agente:")).toBeNull();
      expect(screen.queryByText("Começa quando:")).toBeNull();
      expect(screen.queryByTestId("regua-retomadas")).toBeNull();
      expect(screen.getByText("Retomar orçamento")).toBeTruthy();
      unmount();
    }
  });
});
