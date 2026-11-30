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
  busca: "",
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: h.push, refresh: vi.fn(), replace: vi.fn(), prefetch: vi.fn() }),
  useParams: () => ({}),
  usePathname: () => "/admin/inbox",
  useSearchParams: () => new URLSearchParams(h.busca),
}));
vi.mock("@/lib/api/client", () => ({ apiClient: { get: h.conversas } }));
vi.mock("@/hooks/useAdminInboxRealtime", () => ({ useAdminInboxRealtime: () => undefined }));

import { TooltipProvider } from "@/components/ui/tooltip";
import { InboxList } from "@/app/admin/(protected)/inbox/_components/InboxList";
import { RelatosClient } from "@/app/admin/(protected)/relatos/_client";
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
  h.busca = "";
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
    expect(h.push).toHaveBeenCalledWith("/admin/relatos?status=novo&id=r-novo");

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

describe("caixa da Plataforma: o chip Relatos tem estado próprio", () => {
  const chipRelatos = () => screen.getByRole("button", { name: /^Relatos/ });
  const contador = (c: HTMLElement) => c.querySelector('[data-rd-plataforma="contador"]')?.textContent;

  it("esconde o Carregar mais e o + do contador, que seguem as conversas", async () => {
    h.conversas.mockResolvedValue({ data: [CONVERSA], meta: { has_more: true, cursor: "c2" } });
    const user = userEvent.setup();
    const { container } = montar(true);
    await screen.findByText("O botão de salvar não responde");
    await screen.findByRole("button", { name: "Carregar mais" });
    expect(contador(container)).toBe("3+ itens");

    await user.click(chipRelatos());
    await waitFor(() => expect(screen.queryByText("Helena Prado")).toBeNull());
    expect(screen.queryByRole("button", { name: "Carregar mais" })).toBeNull();
    expect(contador(container)).toBe("2 itens");
  });

  it("mostra o carregamento dos relatos, mesmo com as conversas já carregadas", async () => {
    fetchMock.mockReturnValue(new Promise(() => {}));
    const user = userEvent.setup();
    const { container } = montar(true);
    await screen.findByText("Helena Prado");
    await user.click(chipRelatos());
    expect(screen.getByLabelText("Carregando")).toBeTruthy();
    expect(contador(container)).toBeUndefined();
    expect(screen.queryByText("Nada encontrado")).toBeNull();
  });

  it("mostra o erro dos relatos no lugar do aviso de acompanhamento", async () => {
    h.conversas.mockRejectedValue(new ApiError(403, "support_session_required", undefined, "req"));
    fetchMock.mockResolvedValue({ ok: false, status: 500, json: async () => ({}) });
    const user = userEvent.setup();
    montar(true);
    await screen.findByTestId("caixa-pede-acompanhamento");
    await user.click(chipRelatos());
    expect(await screen.findByTestId("caixa-relatos-erro")).toBeTruthy();
    expect(screen.getByText("Falha ao carregar relatos.")).toBeTruthy();
    expect(screen.queryByTestId("caixa-pede-acompanhamento")).toBeNull();
    expect(screen.queryByText("Nada encontrado")).toBeNull();
  });

  it("sem relatos, diz Nada encontrado mesmo com as conversas em erro", async () => {
    h.conversas.mockRejectedValue(new ApiError(500, "internal_error", undefined, "req"));
    fetchMock.mockResolvedValue({ ok: true, json: async () => ({ data: [] }) });
    const user = userEvent.setup();
    montar(true);
    await screen.findByText("Falha ao carregar conversas.");
    await user.click(chipRelatos());
    expect(await screen.findByText("Nada encontrado")).toBeTruthy();
    expect(screen.queryByText("Falha ao carregar conversas.")).toBeNull();
    expect(screen.queryByTestId("caixa-relatos-limite")).toBeNull();
  });

  it("com relatos, avisa que são os 30 mais recentes e leva à tela de Relatos", async () => {
    const user = userEvent.setup();
    montar(true);
    await screen.findByText("O botão de salvar não responde");
    expect(screen.queryByTestId("caixa-relatos-limite")).toBeNull();
    await user.click(chipRelatos());
    const linha = await screen.findByTestId("caixa-relatos-limite");
    expect(linha.textContent).toBe("Mostrando os 30 relatos mais recentes. Ver todos em Relatos.");
    expect(within(linha).getByRole("link", { name: "Ver todos em Relatos." }).getAttribute("href")).toBe(
      "/admin/relatos",
    );
  });
});

describe("tela de Relatos lê status e id da URL", () => {
  const DETALHE = {
    ...RELATOS[1],
    admin_note: null,
    tem_print: false,
    context: {},
    print_url: null,
  };

  function respostas() {
    fetchMock.mockImplementation(async (url: string) => {
      if (url.startsWith("/api/v1/admin/bug-reports?")) {
        return { ok: true, json: async () => ({ data: [{ ...RELATOS[1], admin_note: null, tem_print: false }], meta: { cursor: null } }) };
      }
      return { ok: true, json: async () => ({ data: DETALHE }) };
    });
  }

  it("status válido filtra a lista e o id abre o diálogo do relato", async () => {
    h.busca = "status=resolvido&id=r-velho";
    respostas();
    renderBase(
      <Envoltorio ligado={false}>
        <RelatosClient />
      </Envoltorio>,
    );
    const dialogo = await screen.findByRole("dialog");
    expect(within(dialogo).getByText("Relato de problema")).toBeTruthy();
    expect(fetchMock).toHaveBeenCalledWith("/api/v1/admin/bug-reports?status=resolvido");
    expect(fetchMock).toHaveBeenCalledWith("/api/v1/admin/bug-reports/r-velho");
  });

  it("status inválido cai em novo, e id fora da lista não abre nada", async () => {
    h.busca = "status=qualquer&id=nao-existe";
    respostas();
    renderBase(
      <Envoltorio ligado={false}>
        <RelatosClient />
      </Envoltorio>,
    );
    await screen.findByText("Erro ao exportar");
    expect(fetchMock).toHaveBeenCalledWith("/api/v1/admin/bug-reports?status=novo");
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(fetchMock).not.toHaveBeenCalledWith(expect.stringContaining("/bug-reports/nao-existe"));
  });
});
