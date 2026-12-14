/**
 * O proxy de saída (#4916, oficial) ALCANÇÁVEL pela tela de Conexões deste fork.
 *
 * O oficial montou `ProxyPadraoDaEmpresa` e `ProxyDoNumero` no `ConnectionsClient`, que aqui só
 * os testes importam: a página `/app/connections` é o `ConexoesShell` com o Gerenciar. Este teste
 * fixa onde as duas peças moram no fork (design, 10/12/2026):
 *  - o proxy do NÚMERO dentro do Gerenciar da conexão por SESSÃO (a que tem sessão no serviço de
 *    WhatsApp da instalação), nunca na instância nem na oficial;
 *  - o padrão da EMPRESA na página de Conexões;
 *  - os dois só para quem as rotas aceitam (administrador): sem a permissão, nem a leitura sai.
 *
 * Roda com: pnpm vitest run --project produto tests/unit/conexoes-proxy-na-tela.test.tsx
 */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { CHANNEL_PROVIDER_UAZAPI, CHANNEL_PROVIDER_WAHA } from "@/lib/channels/capabilities";
import { cartaoDaLinha, type CartaoDaConexao } from "@/lib/channels/conexoes-em-cartoes";

const h = vi.hoisted(() => ({
  admin: true,
  conexoes: [] as unknown[],
  get: vi.fn(),
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: vi.fn(), refresh: vi.fn() }),
  useSearchParams: () => new URLSearchParams(""),
  usePathname: () => "/app/connections",
}));
vi.mock("@/hooks/auth/AuthProvider", () => ({
  useAuth: () => ({ user: { is_platform_admin: false, support: null } }),
  usePermission: () => h.admin,
  usePaisDaOrgAtiva: () => null,
}));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn(), warning: vi.fn() } }));
vi.mock("@/lib/api/client", () => ({
  apiClient: { get: h.get, post: vi.fn(async () => ({ data: {} })), put: vi.fn(), delete: vi.fn(), patch: vi.fn() },
}));
vi.mock("@/components/connections/ChannelAiAccess", () => ({ ChannelAiAccess: () => null }));
vi.mock("@/components/connections/RenomearConexao", () => ({ RenomearConexao: () => <button>Renomear</button> }));
vi.mock("@/components/connections/ConectarComAMeta", () => ({ ConectarComAMeta: () => null }));
vi.mock("@/components/connections/CanalInstanciaClient", () => ({ CanalInstanciaClient: () => null }));
vi.mock("@/components/connections/RedesSociaisClient", async (original) => ({
  ...((await original()) as object),
  RedesSociaisClient: () => null,
}));
vi.mock("@/components/connections/CanalParceiroClient", () => ({ CanalParceiroClient: () => null }));
vi.mock("@/components/connections/CanalGraphParceiroClient", () => ({ CanalGraphParceiroClient: () => null }));
vi.mock("@/components/connections/CanalVozClient", () => ({ CanalVozClient: () => null }));
vi.mock("@/components/connections/TelefoniaClient", () => ({ TelefoniaClient: () => null }));

import { ConexoesShell } from "@/components/connections/ConexoesShell";

const SESSAO = "aaaaaaaa-1111-4111-8111-111111111111";
const INSTANCIA = "bbbbbbbb-2222-4222-8222-222222222222";

function cartao(linha: Record<string, unknown>): CartaoDaConexao {
  return cartaoDaLinha({ created_at: "2026-11-18T00:00:00Z", ...linha });
}
const CARTAO_SESSAO = cartao({ id: SESSAO, provider: CHANNEL_PROVIDER_WAHA, display_name: "Loja", phone_number: "5511900000001", status: "WORKING" });
const CARTAO_INSTANCIA = cartao({ id: INSTANCIA, provider: CHANNEL_PROVIDER_UAZAPI, display_name: "Suporte", phone_number: "5511900000002", status: "WORKING" });

function responder(path: string): unknown {
  if (path === "/api/v1/channels/conexoes") return { data: h.conexoes };
  if (path === "/api/v1/channel-sessions/proxy-padrao") return { data: { proxy: null } };
  if (path === `/api/v1/channel-sessions/${SESSAO}/proxy`) return { data: { proprio: null, padrao_da_empresa: null, efetivo: null, origem: null, saida: null } };
  if (path === "/api/v1/channels/instancia") {
    return {
      data: {
        label: "Instância",
        conexoes: [
          { id: INSTANCIA, display_name: "Suporte", label_color: null, phone_number: "5511900000002", status: "WORKING", webhook_registrado: true },
        ],
      },
    };
  }
  if (path.startsWith("/api/v1/channel-sessions/")) return { data: { status: "WORKING" } };
  if (path.startsWith("/api/v1/ai/pacing")) return { data: { items: [] } };
  throw new Error(`rota inesperada no teste: ${path}`);
}

function montar(wahaConfigured = true) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <ConexoesShell wacallsConfigured={false} wahaConfigured={wahaConfigured} />
    </QueryClientProvider>,
  );
}

const pediu = (rota: string) => h.get.mock.calls.some(([p]) => p === rota);

beforeEach(() => {
  h.admin = true;
  h.conexoes = [CARTAO_SESSAO, CARTAO_INSTANCIA];
  h.get.mockReset();
  h.get.mockImplementation(async (path: string) => responder(path));
});
afterEach(() => cleanup());

describe("proxy padrão da empresa na página de Conexões", () => {
  it("administrador vê a seção", async () => {
    montar();
    await screen.findByTestId(`cartao-conexao-${SESSAO}`);
    expect(await screen.findByText("Proxy padrão da empresa")).toBeInTheDocument();
  });

  it("sem a permissão, a seção não aparece e a rota (só de administrador) não é lida", async () => {
    h.admin = false;
    montar();
    await screen.findByTestId(`cartao-conexao-${SESSAO}`);
    expect(screen.queryByText("Proxy padrão da empresa")).toBeNull();
    expect(pediu("/api/v1/channel-sessions/proxy-padrao")).toBe(false);
  });
  it("instalação sem o WAHA ligado: a seção não aparece", async () => {
    montar(false);
    await screen.findByTestId(`cartao-conexao-${SESSAO}`);
    expect(screen.queryByText("Proxy padrão da empresa")).toBeNull();
    expect(pediu("/api/v1/channel-sessions/proxy-padrao")).toBe(false);
  });
});

describe("proxy do número no Gerenciar", () => {
  it("conexão por sessão: o Gerenciar mostra o proxy de saída do número", async () => {
    montar();
    fireEvent.click(await screen.findByTestId(`gerenciar-${SESSAO}`));
    const dialogo = await screen.findByTestId("gerenciar-conexao");
    expect(await within(dialogo).findByText("Proxy de saída")).toBeInTheDocument();
    await waitFor(() => expect(pediu(`/api/v1/channel-sessions/${SESSAO}/proxy`)).toBe(true));
  });

  it("conexão por instância: o Gerenciar não oferece proxy (a rota é de sessão)", async () => {
    montar();
    fireEvent.click(await screen.findByTestId(`gerenciar-${INSTANCIA}`));
    const dialogo = await screen.findByTestId("gerenciar-conexao");
    await within(dialogo).findByTestId("gerenciar-bloco-comum");
    expect(within(dialogo).queryByText("Proxy de saída")).toBeNull();
    expect(h.get.mock.calls.some(([p]) => String(p).endsWith("/proxy"))).toBe(false);
  });

  it("sem a permissão, o Gerenciar da sessão não mostra nem lê o proxy", async () => {
    h.admin = false;
    montar();
    fireEvent.click(await screen.findByTestId(`gerenciar-${SESSAO}`));
    const dialogo = await screen.findByTestId("gerenciar-conexao");
    await within(dialogo).findByTestId("gerenciar-bloco-comum");
    expect(within(dialogo).queryByText("Proxy de saída")).toBeNull();
    expect(pediu(`/api/v1/channel-sessions/${SESSAO}/proxy`)).toBe(false);
  });
});
