/**
 * ONDA 7 (C) — Conexões, Webhooks e regras antigas, e os restos da onda B nas telas de IA.
 *
 *   Conexões:  banner de alerta, etiqueta colorida, "Reconectar" nos cartões que pararam,
 *              título + busca + "Criar conexão" na mesma faixa. Desligada, DOM de antes.
 *   Webhooks:  faixa "Tela antiga", busca + chips + tabela única; as quatro abas seguem
 *              alcançáveis em "Ver em detalhe".
 *   IA:        Agentes (ação inteira e busca/chips dentro da faixa), "Chaves secretas" na linha
 *              dos botões de Automações, faixa de Follow-ups com as abas dentro.
 *
 * NÃO prova a aparência: jsdom não pinta.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { CartaoDaConexao } from "@/lib/channels/conexoes-em-cartoes";

const h = vi.hoisted(() => ({ conexoes: [] as unknown[], larga: false }));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: vi.fn(), refresh: vi.fn(), push: vi.fn() }),
  useSearchParams: () => new URLSearchParams(""),
  usePathname: () => "/app",
}));
vi.mock("@/hooks/auth/AuthProvider", () => ({
  useAuth: () => ({ user: { is_platform_admin: false, support: null, id: "u-1" }, activeOrg: { orgId: "org-1", role: "admin" } }),
  useActiveOrg: () => ({ orgId: "org-1", name: "Loja", role: "admin" }),
  useFusoDaOrganizacao: () => "America/Sao_Paulo",
  usePermission: () => true,
}));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn(), warning: vi.fn() } }));
vi.mock("@/hooks/i18n/useT", () => ({ useT: () => (s: string) => s }));
vi.mock("@/lib/api/client", () => ({
  apiClient: {
    get: vi.fn(async (path: string) => {
      if (path === "/api/v1/channels/conexoes") return { data: h.conexoes };
      if (path === "/api/v1/automation-rules") {
        return { data: [{ id: "r1", name: "Avisar o vendedor", is_active: true, last_run_at: "2026-11-20T15:00:00Z", run_count: 214, created_at: "2025-08-01T10:00:00Z" }] };
      }
      if (path === "/api/v1/webhook-sources") {
        return { data: [{ id: "f1", name: "Formulário do site", is_active: true, last_received_at: null }] };
      }
      if (path.startsWith("/api/v1/automation-rules/runs")) {
        return { data: [{ id: "e1", status: "failed", created_at: "2026-11-21T10:00:00Z", automation_rules: { name: "Avisar o vendedor" }, actions_result: [] }] };
      }
      return { data: {} };
    }),
    post: vi.fn(async () => ({ data: {} })),
    delete: vi.fn(async () => ({})),
  },
}));

import { AutomacoesList } from "@/app/app/automacoes/_components/AutomacoesList";
import { ListaUnicaDeWebhooks } from "@/app/app/webhooks/_components/ListaUnicaDeWebhooks";
import { avisoDaConexao, CartaoDeConexao } from "@/components/connections/CartaoDeConexao";
import { ConexoesShell } from "@/components/connections/ConexoesShell";
import { ProvedorDoRedesign } from "@/lib/redesign/contexto";

const css = readFileSync(join(process.cwd(), "app/globals.css"), "utf8");

const PARADA: CartaoDaConexao = {
  id: "11111111-1111-4111-8111-111111111111",
  provider: "uazapi",
  tipo: "whatsapp_qr",
  via: null,
  nome: "Suporte",
  numero_ou_handle: "+55 35 99701-4432",
  status: "desconectado",
  status_bruto: "FAILED",
  pareamento: "instancia",
  created_at: "2026-11-17T00:00:00Z",
  cor: "rosa",
  oficial: null,
};
const NO_AR: CartaoDaConexao = { ...PARADA, id: "22222222-2222-4222-8222-222222222222", nome: "Vendas", status: "conectado", status_bruto: "WORKING", cor: null };

function ligado({ children }: { children: ReactNode }) {
  return <ProvedorDoRedesign ligado>{children}</ProvedorDoRedesign>;
}
function comQuery(el: ReactNode) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return <QueryClientProvider client={qc}>{el}</QueryClientProvider>;
}

beforeEach(() => {
  vi.stubGlobal("matchMedia", (q: string) => ({
    matches: h.larga && q.includes("min-width"),
    media: q,
    addEventListener: () => {},
    removeEventListener: () => {},
  }));
  vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ data: [] }), { status: 200 })));
});
afterEach(() => {
  cleanup();
  h.conexoes = [];
  h.larga = false;
  vi.unstubAllGlobals();
});

describe("Conexões — cartão", () => {
  it("desligado: 'Gerenciar', sem etiqueta, sem aviso, sem nenhum data-rd-conexoes", () => {
    const { container } = render(<CartaoDeConexao conexao={PARADA} aoGerenciar={() => {}} />);
    expect(screen.getByRole("button", { name: "Gerenciar Suporte" })).toBeTruthy();
    expect(screen.queryByText("Reconectar")).toBeNull();
    expect(screen.queryByText(/Parou de receber/)).toBeNull();
    expect(container.querySelectorAll("[data-rd-conexoes]")).toHaveLength(0);
  });

  it("ligado e parada: 'Reconectar' (mesma ação), aviso e etiqueta na cor escolhida", () => {
    const aoGerenciar = vi.fn();
    const { container } = render(<CartaoDeConexao conexao={PARADA} aoGerenciar={aoGerenciar} />, { wrapper: ligado });
    const botao = screen.getByRole("button", { name: "Reconectar Suporte" });
    expect(botao.getAttribute("data-rd-conexoes")).toBe("reconectar");
    fireEvent.click(botao);
    expect(aoGerenciar).toHaveBeenCalledTimes(1);
    expect(screen.getByText("Parou de receber mensagens. Reconecte para voltar.")).toBeTruthy();
    const etiqueta = container.querySelector('[data-rd-conexoes="etiqueta"] [data-cor-da-conexao]');
    expect(etiqueta?.getAttribute("data-cor-da-conexao")).toBe("rosa");
  });

  it("ligado e conectada: segue 'Gerenciar', sem aviso", () => {
    render(<CartaoDeConexao conexao={NO_AR} aoGerenciar={() => {}} />, { wrapper: ligado });
    expect(screen.getByRole("button", { name: "Gerenciar Vendas" }).getAttribute("data-rd-conexoes")).toBe("gerenciar");
    expect(screen.queryByText(/Parou de receber/)).toBeNull();
  });

  it("o aviso só diz o que o estado prova", () => {
    expect(avisoDaConexao({ ...PARADA, pareamento: "sessao" })).toBe("parou_por_sessao");
    expect(avisoDaConexao(PARADA)).toBe("parou");
    expect(avisoDaConexao({ ...PARADA, status: "precisa_atencao", status_bruto: "SCAN_QR_CODE" })).toBe("aguardando_qr");
    expect(avisoDaConexao({ ...PARADA, tipo: "instagram", status: "precisa_atencao", status_bruto: "STARTING" })).toBeNull();
  });
});

describe("Conexões — tela", () => {
  const cab = <h1>Conexões</h1>;

  it("desligado: sem faixa, sem banner, 'Criar'", async () => {
    h.conexoes = [PARADA, NO_AR];
    const { container } = render(comQuery(<ConexoesShell wahaConfigured={false} wacallsConfigured={false} cabecalho={cab} />));
    await screen.findByTestId("grade-de-conexoes");
    expect(container.querySelectorAll("[data-rd-conexoes]")).toHaveLength(0);
    expect(screen.queryByTestId("alerta-de-conexoes")).toBeNull();
    expect(screen.getByTestId("btn-criar-conexao").textContent).toBe("Criar");
    expect(screen.queryByRole("heading", { name: "Conexões" })).toBeNull();
  });

  it("ligado: título, busca, contador e 'Criar conexão' na mesma faixa; banner com 'Ver conexão'", async () => {
    h.conexoes = [PARADA, NO_AR];
    const { container } = render(comQuery(<ConexoesShell wahaConfigured={false} wacallsConfigured={false} cabecalho={cab} />), { wrapper: ligado });
    await screen.findByTestId("grade-de-conexoes");
    const faixa = container.querySelector('header[data-rd-conexoes="faixa"]') as HTMLElement;
    expect(within(faixa).getByRole("heading", { name: "Conexões" })).toBeTruthy();
    expect(within(faixa).getByTestId("busca-conexoes")).toBeTruthy();
    expect(within(faixa).getByTestId("contador-conexoes")).toBeTruthy();
    expect(within(faixa).getByTestId("btn-criar-conexao").textContent).toContain("Criar conexão");
    const banner = screen.getByTestId("alerta-de-conexoes");
    expect(banner.textContent).toContain("“Suporte” parou de receber mensagens");
    expect(container.querySelector('[data-rd-conexoes="corpo"]')?.contains(banner)).toBe(true);
    fireEvent.click(within(banner).getByRole("button", { name: "Ver conexão" }));
  });

  it("ligado e tudo conectado: sem banner", async () => {
    h.conexoes = [NO_AR];
    render(comQuery(<ConexoesShell wahaConfigured={false} wacallsConfigured={false} cabecalho={cab} />), { wrapper: ligado });
    await screen.findByTestId("grade-de-conexoes");
    expect(screen.queryByTestId("alerta-de-conexoes")).toBeNull();
  });
});

describe("Webhooks e regras antigas — lista única", () => {
  it("faixa 'Tela antiga', busca, chips com contagem e tabela única; abas em 'Ver em detalhe'", async () => {
    const { container } = render(comQuery(<ListaUnicaDeWebhooks detalhe={<p data-testid="abas">abas antigas</p>} />), { wrapper: ligado });
    expect(screen.getByText("Tela antiga. Para regras novas, use Automações.")).toBeTruthy();
    await screen.findByText("Formulário do site");
    expect(screen.getByRole("searchbox", { name: "Buscar por nome" })).toBeTruthy();
    for (const chip of ["Todos", "Regra", "Entradas de leads", "Registro"]) {
      expect(screen.getByRole("button", { name: new RegExp(`^${chip}`) })).toBeTruthy();
    }
    expect(screen.getByText("3 de 3 itens")).toBeTruthy();
    const cabecalhos = screen.getAllByRole("columnheader").map((c) => c.textContent);
    expect(cabecalhos).toEqual(["Nome", "Tipo", "Última atividade", "Vezes", "Situação"]);
    expect(screen.getByText("214")).toBeTruthy();
    expect(screen.getByText("Falhou")).toBeTruthy();
    expect(container.querySelector('[data-rd-webhooks="detalhe"] [data-testid="abas"]')).not.toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /^Registro/ }));
    expect(screen.getByText("1 de 3 itens")).toBeTruthy();
  });
});

describe("Automações — 'Chaves secretas' na linha dos botões", () => {
  const AUTOMACAO = { id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", name: "Novo lead", status: "active", active_version_id: "v1", handoff_policy: "pause", updated_at: "2026-11-18T12:00:00Z" };
  const lista = () => comQuery(<AutomacoesList initialData={[AUTOMACAO] as never} followups={[]} regras={[]} />);

  it("ligado e largo: o link está no grupo de ações, antes de Importar", () => {
    h.larga = true;
    const { container } = render(lista(), { wrapper: ligado });
    const acoes = container.querySelector('[data-rd-automacoes="acoes"]') as HTMLElement;
    const link = within(acoes).getByRole("link", { name: "Chaves secretas" });
    const importar = within(acoes).getByTestId("importar-automacao-botao");
    expect(link.compareDocumentPosition(importar) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("desligado: nenhum link na lista (ele é do cabeçalho da página)", () => {
    h.larga = true;
    render(lista());
    expect(screen.queryByRole("link", { name: "Chaves secretas" })).toBeNull();
  });
});

describe("Agentes de IA — a faixa branca reúne título, ação, busca e chips", () => {
  const agente = (id: string, nome: string) => ({
    id, organization_id: "org-1", name: nome, description: null, system_prompt: "", is_active: true, is_default: false,
    config: {}, guardrails: null, active_kb_version_id: null, kind: "mcp_agent", priority: 1, paused_at: null,
    archived_at: null, versao_publicada: null, versoes_rascunho: [], model: "claude-sonnet-4-6",
    published_version_id: "v-1", created_at: "2026-11-01T12:00:00Z", updated_at: "2026-11-01T12:00:00Z",
  });
  const lista = [agente("a-1", "Atendimento")];
  const cab = <div><h1>Agentes de IA</h1></div>;

  it("ligado: o cabeçalho, 'Novo agente', a busca e os chips estão no MESMO header da faixa", async () => {
    const { AgentsList } = await import("@/app/app/ai/agents/_components/AgentsList");
    const { container } = render(comQuery(<AgentsList initialData={lista as never} canWrite cabecalho={cab} />), { wrapper: ligado });
    const faixa = container.querySelector('header[data-rd-faixa="cabecalho"]') as HTMLElement;
    expect(within(faixa).getByRole("heading", { name: "Agentes de IA" })).toBeTruthy();
    expect(within(faixa).getByText("Novo agente")).toBeTruthy();
    expect(within(faixa).getByRole("searchbox", { name: "Buscar agente pelo nome" })).toBeTruthy();
    expect(within(faixa).getByRole("button", { name: /^Todos/ })).toBeTruthy();
    // Nenhum grupo de ações solto na barra (era ele que a regra de grade sobrepunha ao título).
    expect(container.querySelector('[data-rd-ia="barra"]')).toBeNull();
  });

  it("desligado: sem faixa, 'Criar novo' na barra de sempre", async () => {
    const { AgentsList } = await import("@/app/app/ai/agents/_components/AgentsList");
    const { container } = render(comQuery(<AgentsList initialData={lista as never} canWrite />));
    expect(container.querySelector("[data-rd-faixa]")).toBeNull();
    expect(screen.getByText("Criar novo")).toBeTruthy();
  });
});

describe("CSS da onda 7 (C)", () => {
  const bloco = css.slice(css.indexOf("/* redesign: onda7 casco ──"), css.indexOf("/* redesign: onda7 casco — fim"));

  it("a ação de Agentes não é mais sobreposta ao cabeçalho por !important", () => {
    expect(bloco).not.toMatch(/data-rd-ia="pagina"\]\[data-rd-faixa="tela"\]:has/);
    expect(bloco).toMatch(/data-rd-faixa="cabecalho"\] > \[data-rd-ia="faixa-topo"\]/);
  });

  it("o link de Chaves secretas do cabeçalho some quando o do grupo existe", () => {
    expect(css).toMatch(/> \[data-rd-automacoes="cabecalho"\] > \[data-rd-automacoes="link-secundario"\] \{\s*display: none;/);
  });

  it("Tags: o cabeçalho com a ação vira linha (título à esquerda, botão à direita)", () => {
    const i = css.indexOf("/* ---- Tags ---- */");
    expect(css.slice(i, i + 500)).toMatch(/flex-direction: row;/);
  });

  it("Follow-ups: a faixa do título ocupa a largura toda, para a ação ir à direita", () => {
    expect(css).toMatch(/\[data-rd-ia="faixa-topo"\] \{\s*align-items: center;\s*align-self: stretch;\s*width: 100%;/);
  });

  it("o bloco novo de Conexões só casa com a chave ligada", () => {
    const novo = css.slice(css.indexOf("/* ── Onda 7: faixa branca de ponta a ponta, banner de alerta"), css.indexOf("/* redesign: conexoes — fim"));
    const seletores = novo.match(/^[ \t]*\[[^{]*\{/gm) ?? [];
    expect(seletores.length).toBeGreaterThan(8);
    for (const s of seletores) expect(s.trimStart().startsWith('[data-redesign="ligado"]')).toBe(true);
  });
});
