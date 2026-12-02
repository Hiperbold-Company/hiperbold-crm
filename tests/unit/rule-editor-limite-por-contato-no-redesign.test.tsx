/**
 * Com o redesign ligado, o bloco "Não repetir para o mesmo contato" do gatilho de
 * ligação perdida leva o wrapper `data-rd-regras="limite"` (que o CSS usa para
 * tirar o fio de cima quando ele é o primeiro filho do cartão); desligado, a
 * marcação antiga fica sem wrapper.
 */
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

import { ProvedorDoRedesign } from "@/lib/redesign/contexto";

beforeAll(() => {
  const proto = window.HTMLElement.prototype as unknown as Record<string, unknown>;
  proto.hasPointerCapture ??= () => false;
  proto.setPointerCapture ??= () => undefined;
  proto.releasePointerCapture ??= () => undefined;
  proto.scrollIntoView ??= () => undefined;
});

vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock("@/lib/api/client", () => ({
  apiClient: {
    get: vi.fn(async () => ({ data: [] })),
    post: vi.fn(),
    patch: vi.fn(),
    put: vi.fn(),
    del: vi.fn(),
  },
}));
vi.mock("@/hooks/webhooks/useAutomationRules", () => ({
  useCreateAutomationRule: () => ({ isPending: false, mutateAsync: vi.fn() }),
  useUpdateAutomationRule: () => ({ isPending: false, mutateAsync: vi.fn() }),
}));
vi.mock("@/hooks/webhooks/useWebhookSources", () => ({
  useWebhookSources: () => ({ data: { data: [] } }),
  usePipelines: () => ({ data: { data: [] } }),
  usePipelineStages: () => ({ data: undefined }),
}));

import { RuleEditor } from "@/app/app/webhooks/_components/RuleEditor";
import type { AutomationRuleRow } from "@/hooks/webhooks/useAutomationRules";

const REGRA: AutomationRuleRow = {
  id: "regra-1",
  organization_id: "org-1",
  name: "Ligação perdida",
  trigger_event: "voice_call.missed",
  conditions: [],
  actions: [{ type: "add_tag", config: { tags: ["perdida"] } }],
  trigger_config: {},
  is_active: true,
  last_run_at: null,
  run_count: 0,
  created_at: "2026-01-01T00:00:00Z",
  updated_at: "2026-01-01T00:00:00Z",
  last_change_actor_kind: null,
  last_change_at: null,
};

function montar(redesign: boolean) {
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <ProvedorDoRedesign ligado={redesign}>
        <RuleEditor open onOpenChange={vi.fn()} rule={REGRA} />
      </ProvedorDoRedesign>
    </QueryClientProvider>,
  );
  return document.getElementById("repetir-apos-horas-ligacao");
}

afterEach(cleanup);

describe("RuleEditor — ligação perdida: limite por contato", () => {
  it("redesign ligado: o bloco está dentro de data-rd-regras=limite", () => {
    const campo = montar(true);
    expect(campo, "o campo do intervalo não apareceu").not.toBeNull();
    expect(campo!.closest('[data-rd-regras="limite"]')).not.toBeNull();
    expect(screen.getByText("Não repetir para o mesmo contato por")).toBeTruthy();
  });

  it("ajuda ligada ao campo, unidade ao lado e texto novo", () => {
    const campo = montar(false);
    expect(campo!.getAttribute("aria-describedby")).toBe("repetir-apos-horas-ligacao-ajuda");
    expect(document.getElementById("repetir-apos-horas-ligacao-ajuda")?.textContent).toContain(
      "Deixe vazio para agir a cada ligação perdida.",
    );
    expect(screen.getByText("horas")).toBeTruthy();
  });

  it("redesign desligado: sem wrapper", () => {
    const campo = montar(false);
    expect(campo).not.toBeNull();
    expect(campo!.closest("[data-rd-regras]")).toBeNull();
  });
});
