/**
 * FASE 2E — a caixa da Plataforma (`/admin/inbox`) junta conversas e relatos de problema quando o
 * redesign está LIGADO. Comportamento pela fronteira: a API de conversas (apiClient) e a de relatos
 * (fetch) são os dublês; o componente, os hooks e a lista são os de verdade.
 */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render as renderBase, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  conversas: vi.fn(),
  push: vi.fn(),
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: h.push, refresh: vi.fn(), replace: vi.fn(), prefetch: vi.fn() }),
  useParams: () => ({}),
  usePathname: () => "/admin/inbox",
  useSearchParams: () => new URLSearchParams(""),
}));
vi.mock("@/lib/api/client", () => ({ apiClient: { get: h.conversas } }));
vi.mock("@/hooks/useAdminInboxRealtime", () => ({ useAdminInboxRealtime: () => undefined }));

import { TooltipProvider } from "@/components/ui/tooltip";
import { InboxList } from "@/app/admin/(protected)/inbox/_components/InboxList";
import { ApiError } from "@/lib/api/types";
import { IdiomaProvider } from "@/lib/i18n/IdiomaProvider";
import { ProvedorDoRedesign } from "@/lib/redesign/contexto";

const CONVERSA = {
  id: "c1",
  organization_id: "o1",
  contact_id: null,
  channel: "whatsapp",
  status: "open",
  last_inbound_at: null,
  last_message_at: "2026-11-28T12:00:00.000Z",
  last_message_preview: "Quero agendar",
  unread_count_for_assignee: 0,
  created_at: "2026-11-01T12:00:00.000Z",
  organizations: { display_name: "Clínica Bem Estar", slug: "bem-estar" },
  contacts: { name: "Helena Prado", phone_number: null },
};

const RELATOS = [
  {
    id: "r-novo",
    description: "O botão de salvar não responde",
    page_url: "/app/contacts",
    status: "novo",
    created_at: "2026-11-29T12:00:00.000Z",
    empresa: "Studio Corpo em Foco",
    usuario_email: null,
  },
  {
    id: "r-velho",
    description: "Erro ao exportar",
    page_url: null,
    status: "resolvido",
    created_at: "2026-11-20T12:00:00.000Z",
    empresa: null,
    usuario_email: null,
  },
];

function Envoltorio({ children, ligado }: { children: ReactNode; ligado: boolean }) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return (
    <QueryClientProvider client={qc}>
      <IdiomaProvider locale="pt-BR">
        <TooltipProvider>
          <ProvedorDoRedesign ligado={ligado}>{children}</ProvedorDoRedesign>
        </TooltipProvider>
      </IdiomaProvider>
    </QueryClientProvider>
  );
}

function montar(ligado: boolean) {
  return renderBase(
    <Envoltorio ligado={ligado}>
      <InboxList />
    </Envoltorio>,
  );
}

const fetchMock = vi.fn();

beforeEach(() => {
  h.push.mockReset();
  h.conversas.mockReset();
  h.conversas.mockResolvedValue({ data: [CONVERSA], meta: { has_more: false, cursor: null } });
  fetchMock.mockReset();
  fetchMock.mockResolvedValue({ ok: true, json: async () => ({ data: RELATOS }) });
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("caixa da Plataforma com relatos", () => {
  it("ligado: mostra conversa e relatos com tipo e status, do mais recente ao mais antigo", async () => {
    montar(true);
    await screen.findByText("Helena Prado");
    await screen.findByText("O botão de salvar não responde");

    const botoes = screen.getAllByRole("button").filter((b) => /Helena|botão de salvar|exportar/.test(b.textContent ?? ""));
    expect(botoes.map((b) => b.textContent)).toEqual([
      expect.stringContaining("O botão de salvar não responde"),
      expect.stringContaining("Helena Prado"),
      expect.stringContaining("Erro ao exportar"),
    ]);

    const novo = botoes[0]!;
    expect(within(novo).getByText("Relato")).toBeTruthy();
    expect(within(novo).getByText("Novo")).toBeTruthy();
    const conversa = botoes[1]!;
    expect(within(conversa).getByText("Conversa")).toBeTruthy();
    expect(within(conversa).getByText("Aberto")).toBeTruthy();
    expect(within(botoes[2]!).getByText("Resolvido")).toBeTruthy();
    expect(fetchMock).toHaveBeenCalledWith(expect.stringContaining("/api/v1/admin/bug-reports?status=todos"));
  });

  it("ligado: clicar no relato leva à tela de relatos; o chip Relatos esconde as conversas", async () => {
    const user = userEvent.setup();
    montar(true);
    await user.click(await screen.findByText("O botão de salvar não responde"));
    expect(h.push).toHaveBeenCalledWith("/admin/relatos");

    await user.click(screen.getByRole("button", { name: /^Relatos/ }));
    await waitFor(() => expect(screen.queryByText("Helena Prado")).toBeNull());
    expect(screen.getByText("Erro ao exportar")).toBeTruthy();
  });

  it("desligado: não mostra relato nem pede a API de relatos", async () => {
    montar(false);
    await screen.findByText("Helena Prado");
    expect(screen.queryByText("O botão de salvar não responde")).toBeNull();
    expect(screen.queryByText("Relato")).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("ligado, sem acompanhamento aberto: o aviso fica e os relatos continuam", async () => {
    h.conversas.mockRejectedValue(new ApiError(403, "support_session_required", undefined, "req"));
    montar(true);
    await screen.findByTestId("caixa-pede-acompanhamento");
    expect(await screen.findByText("O botão de salvar não responde")).toBeTruthy();
    expect(screen.getByText("Erro ao exportar")).toBeTruthy();
  });
});
