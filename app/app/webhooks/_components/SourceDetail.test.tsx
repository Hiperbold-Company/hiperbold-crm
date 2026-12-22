/** O que se digita enquanto as perguntas são gravadas não pode ser apagado. */
import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, it, vi } from "vitest";

import type { WebhookSourceRow } from "@/hooks/webhooks/useWebhookSources";

import { SourceDetail } from "./SourceDetail";

const gravar = vi.hoisted(() => vi.fn());
vi.mock("@/hooks/webhooks/useWebhookSources", () => ({
  useUpdateWebhookSource: () => ({ isPending: false, mutateAsync: gravar }),
  useDeleteWebhookSource: () => ({ mutateAsync: vi.fn() }),
  useWebhookSourceEvents: () => ({ data: { data: [] }, refetch: vi.fn() }),
}));
vi.mock("@/hooks/auth/AuthProvider", () => ({ usePermission: () => true }));

const PERGUNTA = { label: "Plano", key: "plano", type: "text" as const, required: false };
const FONTE = {
  id: "src-1",
  name: "Landing page",
  path_token: "tok123",
  is_active: true,
  kind: "form",
  field_map: {},
  form_fields: [PERGUNTA],
  has_secret: false,
  created_at: "2026-01-01T00:00:00.000Z",
  updated_at: "2026-01-01T00:00:00.000Z",
} as unknown as WebhookSourceRow;

it("mantém o que foi digitado durante a gravação, e dá para gravar em seguida", async () => {
  const user = userEvent.setup();
  let terminar!: (resposta: { data: WebhookSourceRow }) => void;
  gravar.mockReturnValueOnce(new Promise((resolve) => (terminar = resolve)));
  render(<SourceDetail source={FONTE} open onOpenChange={() => {}} />);

  const pergunta = screen.getByLabelText("Pergunta exibida");
  const salvar = screen.getByRole("button", { name: "Salvar perguntas" });
  await user.type(pergunta, " escolhido");
  await user.click(salvar);
  const enviada = { ...PERGUNTA, label: "Plano escolhido" };
  await user.type(pergunta, "?");
  await act(async () => terminar({ data: { ...FONTE, form_fields: [enviada] } }));

  expect(pergunta).toHaveValue("Plano escolhido?");
  expect(salvar).toBeEnabled();
});
