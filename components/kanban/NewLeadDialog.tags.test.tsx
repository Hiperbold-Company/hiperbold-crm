/**
 * TAGS NO "NOVO NEGÓCIO" (D-256).
 *
 * O campo era texto livre ("separadas por vírgula") e não sugeria as tags que a
 * empresa já tem. Agora é o MESMO seletor com busca da ficha do contato
 * (`EtiquetasDoContato`). Estes casos prendem o comportamento:
 *  1. digitar mostra as tags existentes da organização;
 *  2. escolher uma a inclui no envio;
 *  3. a criação manda em `tags` exatamente as escolhidas (array de strings).
 */
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { Stage } from "@/lib/kanban/types";
import { NewLeadDialog } from "@/components/kanban/NewLeadDialog";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }),
}));
vi.mock("@/hooks/auth/AuthProvider", () => ({
  useActiveOrg: () => ({ currency: "BRL", country: null, role: "agent", orgId: "org-1" }),
  useAuth: () => ({ user: { id: "usuario-eu" } }),
}));
vi.mock("sonner", () => ({
  toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() },
}));
vi.mock("@/hooks/i18n/useT", () => ({ useT: () => (s: string) => s }));
vi.mock("@/components/feedback/ApiErrorToast", () => ({ showApiError: vi.fn() }));

const FUNIL = "11111111-1111-4111-8111-111111111111";
const ETAPA = "22222222-2222-4222-8222-222222222222";

const STAGE: Stage = {
  id: ETAPA,
  organization_id: "org-1",
  pipeline_id: FUNIL,
  name: "Novo",
  slug: "novo",
  position: 0,
  color: null,
  is_won: false,
  is_lost: false,
  is_archived: false,
  expected_duration_hours: null,
};

function resposta(corpo: unknown, status = 200) {
  return new Response(JSON.stringify(corpo), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function rotear() {
  const fetchMock = vi.fn(async (url: unknown, init?: RequestInit) => {
    const caminho = String(url);
    if (caminho.includes("/api/v1/contact-tags"))
      return resposta({ data: ["cliente ouro", "recompra", "vip"] });
    if (caminho.includes("/api/v1/leads") && init?.method === "POST")
      return resposta({ data: { id: "44444444-4444-4444-8444-444444444444", title: "X" } }, 201);
    return resposta({ data: [] });
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

function montar() {
  const qc = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  return render(
    <QueryClientProvider client={qc}>
      <NewLeadDialog open onOpenChange={() => {}} pipelineId={FUNIL} stages={[STAGE]} leads={[]} />
    </QueryClientProvider>,
  );
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe("NewLeadDialog · tags com busca (D-256)", () => {
  it("mostra na busca as tags que a empresa já tem, e filtra pelo texto", async () => {
    rotear();
    const user = userEvent.setup();
    montar();
    expect(screen.queryByText("Tags (separadas por vírgula)")).not.toBeInTheDocument();
    await user.type(screen.getByLabelText("Adicionar tag"), "vi");
    expect(await screen.findByRole("button", { name: "Adicionar tag: vip" })).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Adicionar tag: recompra" }),
    ).not.toBeInTheDocument();
  });

  it("escolher tags existentes as inclui e a criação envia as tags escolhidas", async () => {
    const fetchMock = rotear();
    const user = userEvent.setup();
    montar();
    await user.type(screen.getByLabelText("Título"), "Negócio com tags");
    await user.type(screen.getByLabelText("Adicionar tag"), "vi");
    await user.click(await screen.findByRole("button", { name: "Adicionar tag: vip" }));
    await user.type(screen.getByLabelText("Adicionar tag"), "recom");
    await user.click(await screen.findByRole("button", { name: "Adicionar tag: recompra" }));
    expect(screen.getByRole("button", { name: "Remover tag vip" })).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Criar negócio" }));
    const ehCriacao = ([u, i]: [unknown, RequestInit?]) =>
      String(u).includes("/api/v1/leads") && i?.method === "POST";
    await waitFor(() => expect(fetchMock.mock.calls.some(ehCriacao)).toBe(true));
    const chamada = fetchMock.mock.calls.find(ehCriacao) as [unknown, RequestInit];
    const corpo = JSON.parse(String(chamada[1].body)) as { tags: string[] };
    expect(corpo.tags).toEqual(["vip", "recompra"]);
  });
});
