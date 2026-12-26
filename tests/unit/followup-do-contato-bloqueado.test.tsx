/** Iniciar follow-up de quem bloqueou o atendimento diz o motivo, e não só que falhou. */
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, expect, it, vi } from "vitest";

import { FollowupDoContato } from "@/components/inbox/FollowupDoContato";
import { ApiError } from "@/lib/api/types";

const m = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn(), erro: vi.fn() }));
vi.mock("@/lib/api/client", () => ({ apiClient: { get: m.get, post: m.post } }));
vi.mock("@/hooks/i18n/useT", () => {
  const t = (s: string) => s;
  return { useT: () => t };
});
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: m.erro } }));

beforeEach(() => {
  vi.clearAllMocks();
  m.get.mockImplementation(async (url: string) =>
    url.includes("enrollments")
      ? { data: [], meta: { pode_inscrever: true } }
      : { data: [{ id: "f1", name: "Retomada", status: "active", active_version_id: "v1" }] },
  );
});

it.each([
  ["contact_blocked", "Contato bloqueou o atendimento."],
  ["internal_error", "Não foi possível iniciar o follow-up."],
])("recusa %s mostra: %s", async (codigo, frase) => {
  m.post.mockRejectedValue(new ApiError(422, codigo, undefined, "req-1", "texto da rota"));
  render(<FollowupDoContato contactId="c1" somenteLeitura={false} podeParar />);
  await userEvent.selectOptions(await screen.findByTestId("escolher-fluxo-followup"), "f1");
  await userEvent.click(screen.getByTestId("iniciar-followup"));
  await waitFor(() => expect(m.erro).toHaveBeenCalledWith(frase));
});
