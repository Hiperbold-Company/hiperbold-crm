/**
 * FASE 8 — design do follow-up e da automação (redesign v49).
 *
 * Redesign ligado:
 *   · o painel do gatilho leva a marca do painel do v49 (`data-rd-gatilho="painel"`);
 *   · "Quando o cliente responder, mover o card para" e o filtro de funil/etiqueta do
 *     «Negócio criado» ficam num bloco próprio (`data-rd-gatilho="opcao"`), separados
 *     do campo principal;
 *   · na condição das Automações, o seletor do «Motivo da perda» ganha rótulo, como
 *     os outros campos da regra.
 * Visual de antes: nenhuma marca nova e o seletor de motivo sem rótulo, como era.
 */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createElement, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const getMock = vi.fn();
vi.mock("@/lib/api/client", () => ({
  apiClient: { get: (...a: unknown[]) => getMock(...a), patch: vi.fn(), post: vi.fn() },
}));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn(), warning: vi.fn() } }));
vi.mock("@/hooks/i18n/useT", () => ({ useT: () => (s: string) => s }));
vi.mock("@/hooks/inbox/useAssignableMembers", () => ({
  useAssignableMembers: () => ({ data: [] }),
}));
vi.mock("@/hooks/followup/useFollowupFlows", () => ({ useFollowupFlows: () => ({ data: [] }) }));

import { TriggerConfigControl } from "@/components/fluxos/editor/TriggerConfigControl";
import { CondicaoAutomacaoForm } from "@/components/fluxos/editor/forms/automacao/CondicaoAutomacaoForm";
import { ProvedorDoRedesign } from "@/lib/redesign/contexto";

const FLUXO = "66666666-6666-4666-8666-666666666666";
const ETAPA = "77777777-7777-4777-8777-777777777777";

beforeEach(() => {
  getMock.mockResolvedValue({ data: [] });
});
afterEach(cleanup);

function montar(no: ReactNode, ligado: boolean) {
  const cliente = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  return render(
    createElement(
      QueryClientProvider,
      { client: cliente },
      createElement(ProvedorDoRedesign, { ligado, children: no }),
    ),
  );
}

async function painelDoGatilho(triggerConfig: Record<string, unknown>, ligado: boolean) {
  const user = userEvent.setup();
  montar(createElement(TriggerConfigControl, { flowId: FLUXO, triggerConfig }), ligado);
  await user.click(screen.getByTestId("trigger-config-button"));
  return screen.getByTestId("trigger-config-panel");
}

describe("Painel do gatilho — redesign ligado", () => {
  it("etapa do funil: «mover ao responder» fica num bloco próprio", async () => {
    const painel = await painelDoGatilho(
      { kind: "stage_change", params: { stage_id: ETAPA } },
      true,
    );
    expect(painel.getAttribute("data-rd-gatilho")).toBe("painel");
    const bloco = screen
      .getByTestId("trigger-move-on-reply-select")
      .closest('[data-rd-gatilho="opcao"]');
    expect(bloco).not.toBeNull();
    // O campo principal (a etapa) fica FORA do bloco das opções.
    expect(bloco?.contains(screen.getByTestId("trigger-stage-select"))).toBe(false);
  });

  it("negócio criado: funil e etiqueta no mesmo bloco de opção", async () => {
    await painelDoGatilho({ kind: "lead_created" }, true);
    const bloco = screen
      .getByTestId("trigger-lead-pipeline-select")
      .closest('[data-rd-gatilho="opcao"]');
    expect(bloco).not.toBeNull();
    expect(bloco?.contains(screen.getByTestId("trigger-lead-tag"))).toBe(true);
  });
});

describe("Painel do gatilho — visual de antes", () => {
  it("nenhuma marca nova", async () => {
    const painel = await painelDoGatilho(
      { kind: "stage_change", params: { stage_id: ETAPA } },
      false,
    );
    expect(painel.getAttribute("data-rd-gatilho")).toBeNull();
    expect(painel.querySelector("[data-rd-gatilho]")).toBeNull();
  });
});

describe("Condição das Automações — Motivo da perda", () => {
  const config = {
    combinator: "and" as const,
    checks: [{ kind: "lost_reason" as const, op: "eq" as const, value: "" }],
  };

  it("redesign ligado: o seletor tem rótulo", () => {
    montar(createElement(CondicaoAutomacaoForm, { config, onChange: vi.fn() } as never), true);
    const seletor = screen.getByTestId("regra-motivo-da-perda");
    expect(seletor.id).toBe("regra-0-motivo");
    expect(document.querySelector('label[for="regra-0-motivo"]')?.textContent).toBe("Motivo");
  });

  it("visual de antes: sem rótulo novo", () => {
    montar(createElement(CondicaoAutomacaoForm, { config, onChange: vi.fn() } as never), false);
    expect(screen.getByTestId("regra-motivo-da-perda").id).toBe("");
    expect(document.querySelector('label[for="regra-0-motivo"]')).toBeNull();
  });
});
