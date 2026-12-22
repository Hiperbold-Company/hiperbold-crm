import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const post = vi.hoisted(() => vi.fn(async () => ({ data: {} })));
vi.mock("@/lib/api/client", () => ({ apiClient: { post } }));

import { RefuseButton } from "./RefuseButton";

type Props = Parameters<typeof RefuseButton>[0];

function montar(props: Partial<Props> = {}) {
  return render(
    <QueryClientProvider client={new QueryClient()}>
      <RefuseButton requestId="p1" status="received" attempts={0} requestPayload={{}} {...props} />
    </QueryClientProvider>,
  );
}

beforeEach(() => post.mockClear());

describe("RefuseButton", () => {
  it.each<[string, Partial<Props>]>([
    ["em processamento", { status: "processing" }],
    ["concluído", { status: "completed" }],
    ["em revisão", { status: "pending_review", attempts: 1 }],
    ["já tentado", { attempts: 1 }],
    ["já aprovado por alguém", { requestPayload: { aprovacao_manual: true } }],
  ])("pedido %s: sem botão", (_nome, props) => {
    const { container } = montar(props);
    expect(container.querySelector("button")).toBeNull();
  });

  it("só confirma com motivo de 10 caracteres, e manda o motivo aparado", async () => {
    montar();
    fireEvent.click(screen.getByRole("button", { name: "Recusar" }));
    const confirmar = screen.getByRole("button", { name: "Confirmar recusa" }) as HTMLButtonElement;
    const campo = screen.getByLabelText(/Motivo/);

    fireEvent.change(campo, { target: { value: "curto     " } });
    expect(confirmar.disabled).toBe(true);

    fireEvent.change(campo, { target: { value: "  Não é cliente desta empresa.  " } });
    fireEvent.click(confirmar);
    await waitFor(() =>
      expect(post).toHaveBeenCalledWith("/api/v1/lgpd/requests/p1/refuse", {
        refused_reason: "Não é cliente desta empresa.",
      }),
    );
  });
});
