/**
 * PLATAFORMA, LISTAS (onda 7 E): Auditoria, LGPD, Uso, Módulos, Extensões e Caixa de entrada no padrão
 * lista do v49 (cabeçalho de ponta a ponta com KPIs, busca com lupa, chips com contador, "N de N",
 * tabela em cartão). Desligado, o DOM é o de antes: nenhuma peça `data-rd-plataforma` da faixa.
 *
 * Os hooks de leitura são trocados por dados fixos (as linhas); o que se mede é a moldura e o
 * comportamento da busca e dos chips. NÃO prova a aparência: isso é do print.
 *
 * Falta dado (não inventado): colunas Empresas/Plano mínimo (Módulos), "Quem/Tipo/Assunto" e KPIs de
 * relatos (Caixa de entrada: a tela real é conversas, não mensagens da plataforma), chips por
 * categoria de ação com nome de negócio (Auditoria), armazenamento e "limite usado" (Uso).
 */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { TooltipProvider } from "@/components/ui/tooltip";
import { ProvedorDoRedesign } from "@/lib/redesign/contexto";

vi.mock("next/link", () => ({
  default: ({ href, children, ...r }: { href: string; children: ReactNode }) => (
    <a href={href} {...r}>
      {children}
    </a>
  ),
}));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn() }),
  useParams: () => ({}),
}));

const agora = new Date().toISOString();
const linhasAuditoria = [
  { id: "a1", organization_id: null, action: "platform_admin.usage_viewed", actor_user_id: "u-1", resource_type: null, resource_id: null, metadata: {}, request_id: null, created_at: agora, acting_as_platform_admin: true, bypassed_rls: false, organizations: null },
  { id: "a2", organization_id: "o1", action: "pipeline.card_lines_updated", actor_user_id: "u-2", resource_type: "pipeline", resource_id: "p-123456789", metadata: {}, request_id: null, created_at: agora, acting_as_platform_admin: false, bypassed_rls: false, organizations: { display_name: "Clínica", slug: "clinica" } },
  { id: "a3", organization_id: null, action: "platform_admin.users_listed", actor_user_id: "u-1", resource_type: null, resource_id: null, metadata: {}, request_id: null, created_at: agora, acting_as_platform_admin: true, bypassed_rls: false, organizations: null },
];
vi.mock("@/hooks/useAdminAuditLog", () => ({
  useAdminAuditLog: () => ({
    data: { pages: [{ data: linhasAuditoria }] },
    isLoading: false,
    hasNextPage: false,
    isFetchingNextPage: false,
    fetchNextPage: vi.fn(),
  }),
}));
vi.mock("@/hooks/useAdminTenants", () => ({ useAdminTenants: () => ({ data: { pages: [{ data: [] }] } }) }));

const pedidos = [
  { id: "r1aaaaaaaa", organization_id: "o1", request_type: "redact", status: "received", received_at: agora, due_at: agora, completed_at: null, contact_id: null, external_customer_id: null, attempts: 0, emergency: false, scope: "x", error_message: null, tenant_name: "Clínica Bem Estar", tenant_slug: "clinica", risk_level: "ok" },
  { id: "r2bbbbbbbb", organization_id: "o2", request_type: "data_request", status: "completed", received_at: agora, due_at: agora, completed_at: agora, contact_id: null, external_customer_id: null, attempts: 1, emergency: false, scope: "x", error_message: null, tenant_name: "Lima Arquitetura", tenant_slug: "lima", risk_level: "expired" },
];
vi.mock("@/hooks/useAdminLGPDRequests", () => ({
  useAdminLGPDRequests: () => ({
    data: { pages: [{ data: pedidos }] },
    isLoading: false,
    hasNextPage: false,
    isFetchingNextPage: false,
    fetchNextPage: vi.fn(),
  }),
}));

const usoTenants = [
  { organization_id: "o1", tenant_name: "CBEXS Escola", tenant_slug: "cbexs", messages_count: 100, ai_invocations_count: 3, ai_tokens_total: 900, ai_cost_cents: 250, conversations_count: 20, agent_name: "Bia" },
  { organization_id: "o2", tenant_name: "Lima Arquitetura", tenant_slug: "lima", messages_count: 50, ai_invocations_count: 0, ai_tokens_total: 0, ai_cost_cents: 0, conversations_count: 5, agent_name: null },
];
vi.mock("@/hooks/useAdminUsage", () => ({
  useAdminUsage: () => ({ data: { series: {}, tenants: usoTenants }, isLoading: false, isError: false }),
}));
vi.mock("@/components/admin/usage/UsageCharts", () => ({ UsageCharts: () => <div data-testid="graficos" /> }));

vi.mock("@/hooks/useAdminInbox", () => ({
  useAdminInbox: () => ({
    data: {
      pages: [
        {
          data: [
            { id: "c1", organization_id: "o1", contact_id: null, channel: "wa", status: "open", last_inbound_at: null, last_message_at: agora, last_message_preview: "Oi", unread_count_for_assignee: 1, created_at: agora, organizations: { display_name: "Clínica", slug: "clinica" }, contacts: { name: "Ana", phone_number: null } },
          ],
        },
      ],
    },
    fetchNextPage: vi.fn(),
    hasNextPage: false,
    isFetchingNextPage: false,
    isLoading: false,
    isError: false,
  }),
}));
vi.mock("@/hooks/useAdminInboxRealtime", () => ({ useAdminInboxRealtime: () => undefined }));
vi.mock("@/components/extensions/api-client", () => ({ requestExtensionApi: vi.fn() }));

import { AuditClient } from "@/app/admin/(protected)/audit/_client";
import { LgpdAdminClient } from "@/app/admin/(protected)/lgpd/_client";
import { UsageClient } from "@/app/admin/(protected)/usage/_client";
import { InboxList } from "@/app/admin/(protected)/inbox/_components/InboxList";
import { ModulosManager } from "@/components/modulos/ModulosManager";
import { ExtensoesDaInstalacao } from "@/components/redesign/ExtensoesDaInstalacao";

// Os hooks que ficaram de verdade (o resumo da Auditoria, os relatos da caixa) usam react-query:
// eles precisam de um QueryClient e, sem rede, ficam carregando (fetch que nunca responde).
function tela(ligado: boolean, filho: ReactNode) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <TooltipProvider>
        <ProvedorDoRedesign ligado={ligado}>{filho}</ProvedorDoRedesign>
      </TooltipProvider>
    </QueryClientProvider>,
  );
}
const peca = (c: HTMLElement, p: string) => c.querySelector(`[data-rd-plataforma="${p}"]`);

beforeEach(() => {
  vi.stubGlobal("fetch", vi.fn(() => new Promise(() => {})));
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("Auditoria", () => {
  it("desligada: o DOM de antes (Audit Log, sem faixa nem busca)", () => {
    const { container } = tela(false, <AuditClient />);
    expect(screen.getByRole("heading", { name: "Audit Log" })).toBeTruthy();
    expect(peca(container, "faixa-tela")).toBeNull();
    expect(peca(container, "busca-linha")).toBeNull();
    expect(screen.getByRole("button", { name: "Tenants" })).toBeTruthy();
  });

  it("ligada: faixa com título, KPI, busca, chips com contador, N de N e filtros em pt-BR", () => {
    const { container } = tela(true, <AuditClient />);
    expect(screen.getByRole("heading", { name: "Auditoria" })).toBeTruthy();
    expect(peca(container, "faixa-cabecalho")).toBeTruthy();
    expect(peca(container, "kpis")?.textContent).toContain("3");
    expect(container.querySelector('[data-rd-lupa="campo"]')).toBeTruthy();
    expect(screen.getByRole("button", { name: /Todos/ }).getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByRole("button", { name: /platform_admin/ }).textContent).toContain("2");
    expect(peca(container, "contador")?.textContent).toBe("3 de 3 eventos");
    expect(screen.getByRole("button", { name: "Empresas" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Ações" })).toBeTruthy();
    expect(screen.getByPlaceholderText("Ator (ID do usuário)")).toBeTruthy();
    expect(peca(container, "tabela")).toBeTruthy();
    expect(container.querySelectorAll('[data-rd-plataforma="avatar"]').length).toBe(3);
  });

  it("ligada: o chip e a busca recortam as linhas carregadas", () => {
    const { container } = tela(true, <AuditClient />);
    fireEvent.click(screen.getByRole("button", { name: /pipeline/ }));
    expect(peca(container, "contador")?.textContent).toBe("1 de 3 eventos");
    fireEvent.click(screen.getByRole("button", { name: /Todos/ }));
    fireEvent.change(screen.getByRole("searchbox"), { target: { value: "users_listed" } });
    expect(peca(container, "contador")?.textContent).toBe("1 de 3 eventos");
  });
});

describe("LGPD", () => {
  it("desligada: o DOM de antes", () => {
    const { container } = tela(false, <LgpdAdminClient />);
    expect(screen.getByRole("heading", { name: "LGPD — Cross-tenant" })).toBeTruthy();
    expect(peca(container, "faixa-tela")).toBeNull();
  });

  it("ligada: faixa, KPIs reais, chips de status com contador, selos e filtros de tipo/risco", () => {
    const { container } = tela(true, <LgpdAdminClient />);
    expect(screen.getByRole("heading", { name: "LGPD" })).toBeTruthy();
    expect(peca(container, "kpis")?.textContent).toContain("Vencido");
    expect(within(peca(container, "chips") as HTMLElement).getByRole("button", { name: /Concluído/ }).textContent).toContain("1");
    expect(peca(container, "contador")?.textContent).toBe("2 de 2 solicitações");
    expect(container.querySelectorAll('[data-rd-plataforma="selo-estado"]').length).toBe(2);
    // Status virou chips; tipo e risco seguem como seletores.
    expect(screen.getAllByRole("combobox").map((c) => c.textContent)).toEqual(["Todos os tipos", "Todos os riscos"]);
    fireEvent.change(screen.getByRole("searchbox"), { target: { value: "lima" } });
    expect(peca(container, "contador")?.textContent).toBe("1 de 2 solicitações");
  });
});

describe("Uso", () => {
  it("desligada: o DOM de antes", () => {
    const { container } = tela(false, <UsageClient />);
    expect(screen.getByRole("heading", { name: "Uso & Custo" })).toBeTruthy();
    expect(peca(container, "faixa-tela")).toBeNull();
    expect(screen.getByRole("button", { name: "Exportar CSV" })).toBeTruthy();
  });

  it("ligada: KPIs com os totais da tela, período, busca, chips, tabela e gráficos mantidos", () => {
    const { container } = tela(true, <UsageClient />);
    expect(screen.getByRole("heading", { name: "Uso" })).toBeTruthy();
    expect(peca(container, "kpis")?.textContent).toContain("150");
    expect(screen.getByRole("combobox")).toBeTruthy();
    expect(peca(container, "contador")?.textContent).toBe("2 de 2 empresa(s)");
    expect(screen.getByRole("button", { name: "Exportar CSV" })).toBeTruthy();
    expect(screen.getByTestId("graficos")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /Nenhum agente publicado/ }));
    expect(peca(container, "contador")?.textContent).toBe("1 de 2 empresa(s)");
    expect(screen.queryByText("CBEXS Escola")).toBeNull();
  });
});

describe("Módulos", () => {
  const inicial = {
    disponiveis: [
      { slug: "honorarios", nome: "Honorários (advocacia)", descricao: "Contrato de honorários." },
      { slug: "comandas", nome: "Comandas", descricao: "A comanda do atendimento." },
    ],
    instalados: [{ modulo: "comandas", estado: "ativo" as const, instalado_em: agora, reaplicado_em: null, motivo_suspensao: null }],
  };

  it("desligada: cartões de antes, com Instalar e Desligar", () => {
    const { container } = tela(false, <ModulosManager inicial={inicial} />);
    expect(peca(container, "faixa-tela")).toBeNull();
    expect(screen.getByTestId("instalar-honorarios")).toBeTruthy();
    expect(screen.getByTestId("desligar-comandas")).toBeTruthy();
  });

  it("ligada: tabela com cabeçalho, KPIs, chips e os botões Instalar/Desligar na linha", () => {
    const { container } = tela(true, <ModulosManager inicial={inicial} cabecalho={{ titulo: "Módulos", descricao: "Descrição" }} />);
    expect(screen.getByRole("heading", { name: "Módulos" })).toBeTruthy();
    expect(peca(container, "kpis")?.textContent).toContain("2");
    expect(within(screen.getByTestId("modulo-honorarios")).getByTestId("instalar-honorarios")).toBeTruthy();
    expect(within(screen.getByTestId("modulo-comandas")).getByTestId("desligar-comandas")).toBeTruthy();
    expect(screen.getByTestId("estado-comandas").textContent).toBe("Instalado");
    expect(peca(container, "contador")?.textContent).toBe("2 de 2 módulos");
    fireEvent.click(screen.getByRole("button", { name: /Disponível/ }));
    expect(screen.queryByTestId("modulo-comandas")).toBeNull();
    expect(screen.getByTestId("modulo-honorarios")).toBeTruthy();
  });
});

describe("Extensões", () => {
  const catalogos = [{ id: "c1", origin: "https://exemplo.test/catalogo", revision: "3", admitidoEm: "01 de nov. de 2026", digest: "abcdef012345" }];
  const instaladas = [
    { id: "i1", publisher: "acme", name: "agenda-plus", version: "1.2.0", instaladaEm: "02 de nov. de 2026", ligadas: 2, total: 3 },
    { id: "i2", publisher: "acme", name: "parada", version: "0.1.0", instaladaEm: "03 de nov. de 2026", ligadas: 0, total: 0 },
  ];

  it("ligada: faixa, chips por uso, linhas reais e o estado vazio do padrão", () => {
    const { container } = tela(true, <ExtensoesDaInstalacao titulo="Extensões" descricao="D" catalogos={catalogos} instaladas={instaladas} />);
    expect(screen.getByRole("heading", { name: "Extensões" })).toBeTruthy();
    expect(peca(container, "contador")?.textContent).toBe("2 de 2 extensões");
    expect(screen.getByTestId("extensao-acme-agenda-plus").textContent).toContain("2 de 3");
    expect(screen.getByTestId("catalogo-c1").textContent).toContain("abcdef012345");
    fireEvent.click(screen.getByRole("button", { name: /Sem uso/ }));
    expect(screen.queryByTestId("extensao-acme-agenda-plus")).toBeNull();
    cleanup();
    tela(true, <ExtensoesDaInstalacao titulo="T" descricao="D" catalogos={[]} instaladas={[]} />);
    expect(screen.getByTestId("extensoes-sem-catalogo")).toBeTruthy();
    expect(screen.getByTestId("extensoes-sem-instalacao")).toBeTruthy();
  });
});

describe("Caixa de entrada", () => {
  it("desligada: busca e seletor de status de antes, sem cabeçalho do padrão", () => {
    const { container } = tela(false, <InboxList />);
    expect(peca(container, "inbox-cabecalho")).toBeNull();
    expect(screen.getByRole("combobox")).toBeTruthy();
  });

  it("ligada: título, subtítulo, busca com lupa e chips de status no lugar do seletor", () => {
    const { container } = tela(true, <InboxList />);
    expect(screen.getByRole("heading", { name: "Caixa de entrada" })).toBeTruthy();
    expect(container.querySelector('[data-rd-lupa="campo"]')).toBeTruthy();
    expect(screen.queryByRole("combobox")).toBeNull();
    expect(screen.getByRole("button", { name: "Resolvido" })).toBeTruthy();
    // Desde a fase 2e a caixa ligada mistura conversas e relatos: o contador conta "itens".
    expect(peca(container, "contador")?.textContent).toBe("1 itens");
    fireEvent.click(screen.getByRole("button", { name: "Aberto" }));
    expect(screen.getByRole("button", { name: "Aberto" }).getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByText("Ana")).toBeTruthy();
  });

  it("ligada com a conversa ao lado: a faixa fica fora da coluna estreita e a conversa abaixo dela", () => {
    const { container } = tela(true, <InboxList filhos={<p>painel da conversa</p>} />);
    const faixa = peca(container, "inbox-cabecalho") as HTMLElement;
    expect(faixa).toBeTruthy();
    expect(faixa.closest("aside")).toBeNull();
    expect(faixa.querySelector("h1")?.textContent).toBe("Caixa de entrada");
    expect(peca(container, "contador")?.closest("[data-rd-plataforma='inbox-cabecalho']")).toBe(faixa);
    expect(screen.getByText("Ana").closest("aside")).toBeTruthy();
    expect(screen.getByText("painel da conversa").closest("aside")).toBeNull();
  });
});
