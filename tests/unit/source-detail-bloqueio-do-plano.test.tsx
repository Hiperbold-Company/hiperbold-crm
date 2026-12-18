/**
 * Fase F3, tarefa 9 (segunda parte) — em `SourceDetail`, o bloqueio só trava
 * LIGAR uma fonte pausada (pausar não conta contra o teto — ver o comentário
 * da prop no próprio componente).
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";

vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock("@/lib/clipboard", () => ({ copyToClipboard: vi.fn(async () => true) }));

const update = vi.fn();
const del = vi.fn();
vi.mock("@/hooks/webhooks/useWebhookSources", () => ({
  useUpdateWebhookSource: () => ({ mutate: update, isPending: false }),
  useDeleteWebhookSource: () => ({ mutateAsync: del }),
  useWebhookSourceEvents: () => ({ data: { data: [] }, refetch: vi.fn() }),
}));

// O interruptor só aparece para quem pode gerenciar (`automacoes.gerenciar`).
vi.mock("@/hooks/auth/AuthProvider", () => ({ usePermission: () => true }));

import { SourceDetail } from "@/app/app/webhooks/_components/SourceDetail";

const FONTE_PAUSADA = {
  id: "src-1",
  organization_id: "org-1",
  name: "Landing page",
  path_token: "tok123",
  is_active: false,
  authorize_ai_on_capture: false,
  update_existing_lead_on_capture: false,
  reuse_open_lead_on_capture: false,
  confirms_contact_identity: false,
  kind: "form",
  last_received_at: null,
  default_pipeline_id: "p1",
  default_stage_id: "s1",
  redirect_to: null,
  field_map: {},
  form_fields: [],
  has_secret: false,
  created_at: "2026-01-01T00:00:00.000Z",
  updated_at: "2026-01-01T00:00:00.000Z",
  last_change_actor_kind: null,
  last_change_at: null,
};

/**
 * O interruptor que liga/pausa a FONTE. Desde o upstream a tela tem outros três
 * (opções da captação, com `id`); o da fonte é o único sem `id`.
 */
function interruptorDaFonte(): HTMLElement | undefined {
  return screen.queryAllByRole("switch").find((el) => !el.id);
}

afterEach(() => {
  cleanup();
  update.mockReset();
  del.mockReset();
});

describe("bloqueio do plano ao ligar uma fonte pausada", () => {
  it("com o bloqueio valendo, o interruptor fica desabilitado e mostra o motivo", () => {
    render(
      <SourceDetail
        source={FONTE_PAUSADA}
        open
        onOpenChange={() => {}}
        bloqueio={{ desabilitado: true, motivo: "2 de 2 integrações de webhook do plano Starter", suspensa: false }}
      />,
    );

    const interruptor = interruptorDaFonte();
    if (!interruptor) throw new Error("o interruptor da fonte não apareceu");
    expect(interruptor).toBeDisabled();
    expect(interruptor).toHaveAttribute("title", "2 de 2 integrações de webhook do plano Starter");
    expect(
      screen.getByText("2 de 2 integrações de webhook do plano Starter"),
    ).toBeInTheDocument();
  });

  it("sem a prop `bloqueio`, o interruptor continua habilitado como hoje", () => {
    render(<SourceDetail source={FONTE_PAUSADA} open onOpenChange={() => {}} />);

    const interruptor = interruptorDaFonte();
    if (!interruptor) throw new Error("o interruptor da fonte não apareceu");
    expect(interruptor).toBeEnabled();
    expect(interruptor).not.toHaveAttribute("title");
    expect(
      screen.getByText(
        "Pausada, o endereço recusa os envios: nenhum lead novo entra, e os envios recusados não aparecem em Leads recebidos.",
      ),
    ).toBeInTheDocument();
  });
});
