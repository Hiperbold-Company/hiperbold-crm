/** Convite criado sem e-mail enviado: a tela diz o que fazer com o link, sem fornecedor nem "(DEV)". */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

import { InviteForm } from "./InviteForm";

vi.mock("@/hooks/team/useInviteMembers", () => ({
  useInviteMembers: () => ({
    isPending: false,
    mutateAsync: async () => ({
      data: {
        sent: [
          {
            email: "pessoa@example.test",
            accept_url: "https://crm.example.test/team/accept-invite/token",
            email_dispatched: false,
            expires_at: "2026-12-31T12:00:00.000Z",
          },
        ],
        failed: [],
      },
    }),
  }),
}));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

afterEach(cleanup);

it("mostra o link e a instrução", async () => {
  render(<InviteForm />);
  fireEvent.change(screen.getByLabelText("Emails"), { target: { value: "pessoa@example.test" } });
  fireEvent.click(screen.getByRole("button", { name: "Enviar convites" }));

  expect(
    await screen.findByText("O convite foi criado, mas o e-mail não saiu. Copie o link abaixo e envie por outro canal."),
  ).toBeInTheDocument();
  expect(screen.getByText("https://crm.example.test/team/accept-invite/token")).toBeInTheDocument();
  expect(screen.queryByText(/Resend|\(DEV\)/i)).toBeNull();
});
