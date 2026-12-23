/**
 * EXCLUIR UM NEGÓCIO TIRA O CARD NA HORA — E, SE FALHAR, ELE VOLTA COM O ERRO.
 *
 * O relato do dono do produto (18/12/2026): no funil, excluir "fica processando
 * um tempão" e às vezes não exclui de primeira; é preciso recarregar a página e
 * marcar o card de novo. A janela de confirmação ficava aberta, com o botão
 * desligado, até o servidor responder — e o DELETE estourava o prazo do banco.
 *
 * O quadro aqui é o de verdade (`useBoard` lendo pela rota do quadro) com o
 * menu de verdade de cada card (`KanbanCardActions`). Dublê só na borda: a
 * rede (`apiClient`), o realtime do Supabase e o `sonner`.
 */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { KanbanCardActions } from "@/components/kanban/KanbanCardActions";
import { chaveDoQuadro, useBoard } from "@/hooks/kanban/useBoard";
import { ApiError } from "@/lib/api/types";
import type { Lead } from "@/lib/types/leads";

const post = vi.hoisted(() => vi.fn());
const get = vi.hoisted(() => vi.fn());
const toastError = vi.hoisted(() => vi.fn());

vi.mock("@/lib/api/client", () => ({ apiClient: { post, get, patch: vi.fn() } }));
vi.mock("sonner", () => ({ toast: { error: toastError, success: vi.fn(), warning: vi.fn(), info: vi.fn() } }));
vi.mock("@/hooks/realtime/useRealtimeChannel", () => ({
  useRealtimeChannel: () => ({ status: "SUBSCRIBED", ultimaEntrega: null }),
}));
vi.mock("@/hooks/realtime/useRefetchDeSeguranca", () => ({
  useRefetchDeSeguranca: () => undefined,
}));
vi.mock("@/hooks/auth/AuthProvider", () => ({ useActiveOrg: () => null, usePermission: () => true }));
vi.mock("@/hooks/kanban/useUpdateLead", () => ({
  useWinLead: () => ({ mutate: vi.fn(), isPending: false }),
  useEditLead: () => ({ mutate: vi.fn(), isPending: false }),
}));
vi.mock("@/hooks/inbox/useAssignableMembers", () => ({ useAssignableMembers: () => ({ data: [] }) }));
vi.mock("@/hooks/kanban/useAssignableAgents", () => ({ useAssignableAgents: () => ({ data: [] }) }));
vi.mock("@/components/kanban/LoseLeadDialog", () => ({ LoseLeadDialog: () => null }));
vi.mock("@/components/kanban/MoveToOtherPipelineDialog", () => ({ MoveToOtherPipelineDialog: () => null }));
vi.mock("@/components/kanban/EditLeadDialog", () => ({ EditLeadDialog: () => null }));

const PIPE = "p-1";
const ACME = { id: "l-1", title: "Proposta da ACME", owner_user_id: null, owner_agent_id: null } as unknown as Lead;
const BETA = { id: "l-2", title: "Pedido da Beta", owner_user_id: null, owner_agent_id: null } as unknown as Lead;

function quadroCom(leads: Lead[]) {
  return { data: { pipeline: { id: PIPE }, stages: [], leads } };
}

/** O que a rota do quadro devolve agora: muda ao longo do caso, como o banco. */
let leadsNoBanco: Lead[] = [];

function Quadro() {
  const { data } = useBoard(PIPE);
  return (
    <ul>
      {(data?.leads ?? []).map((lead) => (
        <li key={lead.id} className="group">
          <span>{lead.title}</span>
          <KanbanCardActions lead={lead} pipelineId={PIPE} />
        </li>
      ))}
    </ul>
  );
}

function renderQuadro() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={qc}>
      <Quadro />
    </QueryClientProvider>,
  );
  return qc;
}

/** Uma promessa que o caso resolve ou rejeita quando quiser: o servidor "demorando". */
function respostaPendente() {
  let resolver!: (v: unknown) => void;
  let rejeitar!: (e: unknown) => void;
  const promessa = new Promise((res, rej) => {
    resolver = res;
    rejeitar = rej;
  });
  return { promessa, resolver, rejeitar };
}

async function pedirExclusaoDaAcme() {
  const user = userEvent.setup();
  await screen.findByText("Proposta da ACME");
  const [menuDaAcme] = screen.getAllByRole("button", { name: "Ações do negócio" });
  await user.click(menuDaAcme!);
  await user.click(await screen.findByRole("menuitem", { name: "Excluir" }));
  await screen.findByText('Excluir "Proposta da ACME"?');
  await user.click(screen.getByRole("button", { name: "Excluir" }));
}

beforeEach(() => {
  leadsNoBanco = [ACME, BETA];
  post.mockReset();
  toastError.mockReset();
  get.mockReset();
  get.mockImplementation(async (url: string) =>
    url.startsWith(`/api/v1/pipelines/${PIPE}/board`) ? quadroCom(leadsNoBanco) : { data: [] },
  );
});

describe("funil — excluir negócio", () => {
  it("⭐ o card sai do quadro no clique, antes de o servidor responder", async () => {
    const servidor = respostaPendente();
    post.mockReturnValue(servidor.promessa);
    renderQuadro();

    await pedirExclusaoDaAcme();

    // O servidor ainda não respondeu, e o card já saiu; a janela fechou.
    await waitFor(() => expect(screen.queryByText("Proposta da ACME")).toBeNull());
    expect(screen.queryByText('Excluir "Proposta da ACME"?')).toBeNull();
    expect(screen.getByText("Pedido da Beta")).toBeTruthy();
    expect(post).toHaveBeenCalledWith("/api/v1/leads/bulk", {
      action: "delete",
      lead_ids: ["l-1"],
      params: {},
    });

    // O banco confirma: a releitura do quadro já não traz o card.
    leadsNoBanco = [BETA];
    servidor.resolver({ data: { updated_count: 1 } });
    await waitFor(() => expect(get.mock.calls.length).toBeGreaterThanOrEqual(2));
    expect(screen.queryByText("Proposta da ACME")).toBeNull();
    expect(toastError).not.toHaveBeenCalled();
  });

  it("⭐ se a exclusão falhar, o card volta e o erro aparece com a mensagem", async () => {
    const servidor = respostaPendente();
    post.mockReturnValue(servidor.promessa);
    renderQuadro();

    await pedirExclusaoDaAcme();
    await waitFor(() => expect(screen.queryByText("Proposta da ACME")).toBeNull());

    // O DELETE estourou o prazo do banco: a rota devolve 500 e nada foi apagado.
    servidor.rejeitar(new ApiError(500, "internal_error", undefined, "req-1"));

    expect(await screen.findByText("Proposta da ACME")).toBeTruthy();
    // E segue lá depois da releitura que o fim da mutação dispara.
    await waitFor(() => expect(get.mock.calls.filter(([u]) => String(u).includes("/board")).length).toBe(2));
    expect(screen.getByText("Proposta da ACME")).toBeTruthy();
    await waitFor(() => expect(toastError).toHaveBeenCalledTimes(1));
    expect(toastError).toHaveBeenCalledWith("Erro interno. Tente de novo em instantes.", {
      description: "ID: req-1",
    });
  });

  it("uma releitura do quadro durante a exclusão não traz o card de volta", async () => {
    const servidor = respostaPendente();
    post.mockReturnValue(servidor.promessa);
    const qc = renderQuadro();

    await pedirExclusaoDaAcme();
    await waitFor(() => expect(screen.queryByText("Proposta da ACME")).toBeNull());

    // Outra mudança no funil chega pelo realtime e relê o quadro ANTES de o
    // DELETE terminar: o banco ainda tem o card.
    const leiturasAntes = get.mock.calls.filter(([u]) => String(u).includes("/board")).length;
    await qc.invalidateQueries({ queryKey: chaveDoQuadro(PIPE) });
    await waitFor(() =>
      expect(get.mock.calls.filter(([u]) => String(u).includes("/board")).length).toBeGreaterThan(leiturasAntes),
    );
    expect(screen.queryByText("Proposta da ACME")).toBeNull();
    expect(screen.getByText("Pedido da Beta")).toBeTruthy();

    // E quando a exclusão falha, a mesma lista deixa de esconder o card.
    servidor.rejeitar(new ApiError(500, "internal_error", undefined, "req-2"));
    expect(await screen.findByText("Proposta da ACME")).toBeTruthy();
  });
});
