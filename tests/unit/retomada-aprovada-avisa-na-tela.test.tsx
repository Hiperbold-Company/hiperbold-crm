/**
 * Quem aprova uma retomada lê o que vai acontecer. Antes, a tela não dizia nada:
 * "a mensagem está a caminho" e "nenhum agente atende este número" eram o mesmo
 * silêncio. Só a rede é dublada; o clique, o hook e o aviso são os reais.
 */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { toast, Toaster } from "sonner";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const push = vi.fn();
vi.mock("next/navigation", () => ({ useRouter: () => ({ push }) }));

import { ReactivationSlot } from "@/components/kanban/ReactivationSlot";

let resposta: Record<string, unknown>;

beforeEach(() => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => new Response(JSON.stringify({ data: resposta }), { status: 200, headers: { "content-type": "application/json" } })),
  );
});
afterEach(() => {
  toast.dismiss();
  cleanup();
  push.mockReset();
  vi.unstubAllGlobals();
});

function abrir() {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <ReactivationSlot
        leadId="lead-1"
        proposalId="prop-1"
        pipelineId="funil-1"
        expiresAt={new Date(Date.now() + 3_600_000).toISOString()}
      />
      <Toaster />
    </QueryClientProvider>,
  );
}

describe("aprovar a retomada responde na tela", () => {
  it("não vai sair: mostra o motivo e leva à conversa", async () => {
    resposta = {
      status: "accepted",
      envio_agendado: false,
      motivo: "sem_agente",
      mensagem: "Aprovada. Nenhum agente de IA atende este número, então escreva você ao cliente.",
      conversation_id: "conv-1",
    };
    abrir();
    fireEvent.click(screen.getByRole("button", { name: "Retomar contato com este negócio" }));
    const aviso = await screen.findByText(/Nenhum agente de IA atende este número/);
    expect(aviso.closest("[data-sonner-toast]")?.getAttribute("data-type")).toBe("warning");
    fireEvent.click(screen.getByRole("button", { name: "Abrir conversa" }));
    expect(push).toHaveBeenCalledWith("/app/inbox?id=conv-1");
  });

  it("vai sair: confirma como sucesso", async () => {
    resposta = {
      status: "accepted",
      envio_agendado: true,
      motivo: null,
      mensagem: "Aprovada. A IA vai tentar escrever ao cliente no próximo horário de envio permitido. Se não sair, avisamos na Central.",
      conversation_id: "conv-1",
    };
    abrir();
    fireEvent.click(screen.getByRole("button", { name: "Retomar contato com este negócio" }));
    const aviso = await screen.findByText(/A IA vai tentar escrever ao cliente/);
    expect(aviso.closest("[data-sonner-toast]")?.getAttribute("data-type")).toBe("success");
  });

  it("sem conversa: avisa sem oferecer um caminho que não existe", async () => {
    resposta = { status: "accepted", envio_agendado: false, motivo: "sem_conversa", mensagem: "Aprovada. Ainda não há conversa.", conversation_id: null };
    abrir();
    fireEvent.click(screen.getByRole("button", { name: "Retomar contato com este negócio" }));
    await screen.findByText(/Ainda não há conversa/);
    expect(screen.queryByRole("button", { name: "Abrir conversa" })).toBeNull();
  });
});
