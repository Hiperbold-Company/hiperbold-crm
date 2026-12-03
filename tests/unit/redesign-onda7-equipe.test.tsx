/**
 * EQUIPE NA ONDA 7 — igual ao protótipo v49 (Equipe.dc.html): abas Pessoas / Setores / Convites,
 * busca com "N pessoas com acesso de M do plano", colunas Pessoa / Papel / Setores / Status /
 * Capacidade / Carga agora e o cartão dos papéis. Desligado, a tela de sempre (Membros, tabela
 * de membros, convites dentro da primeira aba).
 *
 * Falta dado: "Ausente" (presença) — a tela mostra o que o servidor devolve (De plantão, Fora do
 * horário, Ausente). A página e os componentes rodam de verdade; só leituras de auth, plano e
 * rede são substituídas. NÃO prova a aparência: jsdom não pinta.
 */
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const redesign = vi.hoisted(() => ({ ligado: false, setores: true }));

vi.mock("next/link", () => ({
  default: ({ href, children, ...r }: { href: string; children: ReactNode }) => (
    <a href={href} {...r}>
      {children}
    </a>
  ),
}));
vi.mock("next/navigation", () => ({
  redirect: vi.fn(),
  useRouter: () => ({ refresh: vi.fn(), push: vi.fn(), replace: vi.fn() }),
}));
vi.mock("sonner", () => ({
  toast: { error: vi.fn(), warning: vi.fn(), info: vi.fn(), success: vi.fn() },
}));
vi.mock("@/lib/redesign/chave", () => ({ redesignNaRequisicao: async () => redesign.ligado }));
vi.mock("@/lib/auth/server", () => ({
  requireAuth: async () => ({ id: "u-admin", idioma: "pt-BR" }),
  resolveActiveOrg: async () => ({ orgId: "o1", role: "admin", timezone: "America/Sao_Paulo" }),
}));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => ({}) }));
vi.mock("@/lib/logger", () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));
vi.mock("@/lib/instalacao/modulos", () => ({ moduloLigado: async () => redesign.setores }));
vi.mock("@/components/ajuda/LinkDeAjudaDaTela", () => ({ LinkDeAjudaDaTela: () => null }));
vi.mock("@/lib/billing/planos/plano-da-organizacao", () => ({
  planoDaOrganizacao: async () => ({
    leituraFalhou: false,
    plano: { code: "max", name: "Max", version: 1 },
    contrato: null,
    limites: { membros: 10 },
  }),
}));

const ISO = "2026-11-01T10:00:00Z";
const membros = [
  { user_id: "u-admin", role: "admin", full_name: "Rosana Silva", email: "rosana@x.com.br", accepted_at: ISO, revoked_at: null, invited_at: null, created_at: ISO, last_sign_in_at: null },
  { user_id: "u-agent", role: "agent", full_name: "Marcos Teixeira", email: "marcos@x.com.br", accepted_at: ISO, revoked_at: null, invited_at: null, created_at: ISO, last_sign_in_at: null },
  { user_id: "u-view", role: "viewer", full_name: "Júlia Prado", email: "julia@x.com.br", accepted_at: ISO, revoked_at: null, invited_at: null, created_at: ISO, last_sign_in_at: null },
  { user_id: "u-rev", role: "agent", full_name: "Paulo Reis", email: "paulo@x.com.br", accepted_at: ISO, revoked_at: ISO, invited_at: null, created_at: ISO, last_sign_in_at: null },
];
const atendentes = [
  { user_id: "u-admin", role: "admin", name: "Rosana Silva", email: "rosana@x.com.br", is_available: true, capacity: 6, schedule: {}, updated_at: null, current_load: 2, last_heartbeat_at: null, present: false, sector_ids: ["s1"] },
  { user_id: "u-agent", role: "agent", name: "Marcos Teixeira", email: "marcos@x.com.br", is_available: false, capacity: 8, schedule: {}, updated_at: null, current_load: 8, last_heartbeat_at: null, present: false, sector_ids: [] },
];
const setores = [{ id: "s1", name: "Vendas", description: null, created_at: ISO, updated_at: ISO, member_count: 1, color: null, schedule: {} }];
const convites = [
  { id: "c1", organization_id: "o1", email: "novo@x.com.br", role: "agent", interface_settings: {}, invited_by: null, inviter_name: null, email_dispatched: true, created_at: ISO, last_sent_at: ISO, resend_count: 0, expires_at: "2099-01-01T00:00:00Z", accepted_at: null, revoked_at: null, status: "pendente", accept_url: null },
];

vi.mock("@/lib/api/client", () => ({
  apiClient: {
    get: vi.fn(async (url: string) => {
      if (url === "/api/v1/team") return { data: membros };
      if (url === "/api/v1/attendants/availability") return { data: atendentes };
      if (url === "/api/v1/attendants/sectors") return { data: setores };
      if (url === "/api/v1/team/invites") return { data: convites };
      return { data: [] };
    }),
    post: vi.fn(),
    patch: vi.fn(),
    delete: vi.fn(),
  },
}));

window.HTMLElement.prototype.scrollIntoView = vi.fn();
window.HTMLElement.prototype.hasPointerCapture = vi.fn(() => false);
window.HTMLElement.prototype.setPointerCapture = vi.fn();
window.HTMLElement.prototype.releasePointerCapture = vi.fn();
globalThis.ResizeObserver = class {
  observe() {}
  unobserve() {}
  disconnect() {}
};

import TeamPage from "@/app/app/team/page";
import { PessoasDaEquipeClient } from "@/app/app/team/_components/PessoasDaEquipeClient";
import { ProvedorDoRedesign } from "@/lib/redesign/contexto";

function Envolver({ ligado, children }: { ligado: boolean; children: ReactNode }) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return (
    <QueryClientProvider client={qc}>
      <ProvedorDoRedesign ligado={ligado}>
        {ligado ? <div data-redesign="ligado">{children}</div> : children}
      </ProvedorDoRedesign>
    </QueryClientProvider>
  );
}

async function montarPagina(ligado: boolean) {
  redesign.ligado = ligado;
  const ui = await TeamPage({ searchParams: Promise.resolve({}) });
  return render(<Envolver ligado={ligado}>{ui}</Envolver>);
}

beforeEach(() => {
  redesign.ligado = false;
  redesign.setores = true;
});
afterEach(cleanup);

describe("Equipe — onda 7", () => {
  it("desligado: a tela de sempre (Membros, Atendimento, Permissões, Setores; botão antigo; sem marcas)", async () => {
    const { container } = await montarPagina(false);
    const abas = screen.getAllByRole("tab").map((a) => a.textContent);
    expect(abas).toEqual(["Membros", "Atendimento", "Permissões", "Setores"]);
    expect(screen.getByRole("link", { name: "Convidar membros" })).toBeTruthy();
    expect(screen.getByText("Gestão de membros, roles e atendimento do tenant.")).toBeTruthy();
    expect(container.querySelector("[data-rd-ajustes],[data-rd-faixa]")).toBeNull();
    // convites seguem dentro da aba de membros
    await waitFor(() => expect(screen.getByText("Rosana Silva")).toBeTruthy());
  });

  it("ligado: abas Pessoas / Setores / Convites (com o número) e o botão '+ Convidar pessoas'", async () => {
    const { container } = await montarPagina(true);
    await waitFor(() => expect(screen.getByRole("tab", { name: /Convites/ }).textContent).toBe("Convites1"));
    const abas = screen.getAllByRole("tab").map((a) => a.textContent);
    expect(abas).toEqual(["Pessoas", "Setores", "Convites1", "Atendimento", "Permissões"]);
    const botao = screen.getByRole("link", { name: "+ Convidar pessoas" });
    expect(botao.getAttribute("href")).toBe("/app/team/invite");
    expect(screen.getByText("Quem trabalha aqui, com qual papel e quanta conversa cada um aguenta.")).toBeTruthy();
    expect(container.querySelector('[data-rd-faixa="tela"] > [data-rd-faixa="cabecalho"]')).toBeTruthy();
  });

  it("ligado: busca + 'N pessoas com acesso de M do plano' (3 com acesso; o revogado não conta)", async () => {
    await montarPagina(true);
    await waitFor(() => expect(screen.getByText("3 pessoas com acesso de 10 do plano")).toBeTruthy());
    expect(screen.getByRole("searchbox", { name: "Buscar pessoa" })).toBeTruthy();
  });

  it("ligado: colunas, setor, status, capacidade e carga vêm dos dados reais", async () => {
    redesign.ligado = true;
    const { container } = render(
      <Envolver ligado>
        <PessoasDaEquipeClient currentUserId="u-admin" canManage setoresLigado limiteDoPlano={null} />
      </Envolver>,
    );
    await waitFor(() => expect(screen.getByText("Marcos Teixeira")).toBeTruthy());
    const tabela = container.querySelector('[data-rd-ajustes="pessoas-tabela"]') as HTMLElement;
    const cabecas = within(tabela).getAllByRole("columnheader").map((c) => c.textContent);
    expect(cabecas).toEqual(["Pessoa", "Papel", "Setores", "Status", "Capacidade", "Carga agora", ""]);
    // sem teto no plano: só "N pessoas com acesso"
    expect(screen.getByText("3 pessoas com acesso")).toBeTruthy();
    const linhas = tabela.querySelectorAll('[data-rd-ajustes="pessoas-linha"]');
    const rosana = linhas[0] as HTMLElement;
    expect(within(rosana).getByText("Vendas")).toBeTruthy();
    expect(within(rosana).getByText("De plantão")).toBeTruthy();
    expect(within(rosana).getByText("2 de 6")).toBeTruthy();
    expect((within(rosana).getByLabelText("Capacidade de Rosana Silva") as HTMLInputElement).value).toBe("6");
    const marcos = linhas[1] as HTMLElement;
    expect(within(marcos).getByText("Ausente")).toBeTruthy();
    expect(within(marcos).getByText("8 de 8")).toBeTruthy();
    expect(marcos.querySelector('[data-cheia="sim"]')).toBeTruthy();
    // papel: o próprio admin não troca o papel (selo); a outra pessoa tem seletor com os 4 papéis
    expect(within(rosana).queryByRole("combobox")).toBeNull();
    const seletor = within(marcos).getByLabelText("Papel de Marcos Teixeira") as HTMLSelectElement;
    expect(Array.from(seletor.options).map((o) => o.textContent)).toEqual([
      "Visualizador",
      "Atendente",
      "Gerente",
      "Administrador",
    ]);
    // Visualizador não atende: sem capacidade nem carga inventadas
    const julia = linhas[2] as HTMLElement;
    expect(within(julia).getByText("Só olha, não atende")).toBeTruthy();
    expect(julia.textContent).not.toMatch(/ de \d/);
    // revogado: selo, sem papel nem capacidade
    const paulo = linhas[3] as HTMLElement;
    expect(within(paulo).getByText("Revogado")).toBeTruthy();
    expect(within(paulo).queryByLabelText("Papel de Paulo Reis")).toBeNull();
  });

  it("ligado: cartão dos papéis e a ação de Interface seguem alcançáveis (nada se perde)", async () => {
    redesign.ligado = true;
    render(
      <Envolver ligado>
        <PessoasDaEquipeClient currentUserId="u-admin" canManage setoresLigado limiteDoPlano={10} />
      </Envolver>,
    );
    await waitFor(() => expect(screen.getByText("Marcos Teixeira")).toBeTruthy());
    expect(screen.getByText("Administrador sempre pode tudo.")).toBeTruthy();
    expect(screen.getByText(/só olha: vê conversas e números/)).toBeTruthy();
    expect(screen.getByText(/configura tudo: equipe, canais, plano e segurança/)).toBeTruthy();
    // o menu de cada linha existe (revogar, devolver acesso, interface)
    expect(screen.getByRole("button", { name: "Ações Marcos Teixeira" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Ações Paulo Reis" })).toBeTruthy();
  });

  it("ligado: 'Ausente' é is_available=false; a pessoa se marca, e gerente marca e desmarca os outros", async () => {
    const { apiClient } = await import("@/lib/api/client");
    const patch = vi.mocked(apiClient.patch);
    patch.mockClear();
    const { container } = render(
      <Envolver ligado>
        <PessoasDaEquipeClient currentUserId="u-admin" canManage setoresLigado limiteDoPlano={null} podeMarcarAusencia />
      </Envolver>,
    );
    await waitFor(() => expect(screen.getByText("Marcos Teixeira")).toBeTruthy());
    const linhas = container.querySelectorAll('[data-rd-ajustes="pessoas-linha"]');
    const marcos = linhas[1] as HTMLElement;
    expect(within(marcos).getByText("Ausente")).toBeTruthy();
    within(marcos).getByRole("button", { name: /Voltar ao atendimento/ }).click();
    await waitFor(() =>
      expect(patch).toHaveBeenCalledWith("/api/v1/attendants/availability/u-agent", { is_available: true }),
    );
    const rosana = linhas[0] as HTMLElement;
    within(rosana).getByRole("button", { name: /Marcar como ausente/ }).click();
    await waitFor(() =>
      expect(patch).toHaveBeenCalledWith("/api/v1/attendants/availability/u-admin", { is_available: false }),
    );
    // visualizador não atende: sem botão
    expect(within(linhas[2] as HTMLElement).queryByRole("button", { name: /ausente|Voltar/ })).toBeNull();
  });

  it("ligado: quem não é gerente só mexe na própria ausência", async () => {
    const { container } = render(
      <Envolver ligado>
        <PessoasDaEquipeClient currentUserId="u-agent" canManage={false} setoresLigado limiteDoPlano={null} />
      </Envolver>,
    );
    await waitFor(() => expect(screen.getByText("Marcos Teixeira")).toBeTruthy());
    const linhas = container.querySelectorAll('[data-rd-ajustes="pessoas-linha"]');
    expect(within(linhas[1] as HTMLElement).getByRole("button", { name: /Voltar ao atendimento/ })).toBeTruthy();
    expect(within(linhas[0] as HTMLElement).queryByRole("button", { name: /ausente|Voltar/ })).toBeNull();
  });

  it("ligado: aba Setores em cartões, com membros, selo Ausente e quantos estão disponíveis", async () => {
    const { container } = await montarPagina(true);
    await waitFor(() => expect(screen.getByRole("tab", { name: "Setores" })).toBeTruthy());
    const aba = screen.getByRole("tab", { name: "Setores" });
    aba.focus();
    aba.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
    await waitFor(() => expect(container.querySelector('[data-testid="cartao-de-setor"]')).toBeTruthy());
    const cartao = container.querySelector('[data-testid="cartao-de-setor"]') as HTMLElement;
    expect(within(cartao).getByText("Vendas")).toBeTruthy();
    expect(within(cartao).getByText("Rosana Silva")).toBeTruthy();
    expect(within(cartao).getByTestId("setor-disponiveis").textContent).toBe("1 de 1 disponível");
    expect(within(cartao).queryByText("Ausente")).toBeNull();
    // a gestão existente fica a um botão de distância
    expect(screen.getByRole("button", { name: "Gerenciar setores" })).toBeTruthy();
  });

  it("módulo de setores desligado: a aba Setores some", async () => {
    redesign.setores = false;
    await montarPagina(true);
    await waitFor(() => expect(screen.getByRole("tab", { name: "Pessoas" })).toBeTruthy());
    expect(screen.queryByRole("tab", { name: "Setores" })).toBeNull();
  });
});
