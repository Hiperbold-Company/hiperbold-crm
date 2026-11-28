/**
 * LISTAS DA PLATAFORMA NA ONDA 7 (E, "listas1") — Painel, Incidentes, Empresas,
 * Usuários e Admins da plataforma no padrão lista do v49. Desligada: o DOM de
 * antes (sem busca com lupa, sem pílulas, sem "N de N"). Ligada: cabeçalho com
 * resumo compacto, busca com lupa, pílulas com contador e "N de N".
 *
 * NÃO prova a aparência: jsdom não pinta.
 */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ProvedorDoRedesign } from "@/lib/redesign/contexto";

const apiGet = vi.hoisted(() => vi.fn());
vi.mock("@/lib/api/client", () => ({
  apiClient: { get: apiGet, patch: vi.fn(), post: vi.fn(), delete: vi.fn() },
}));
vi.mock("next/link", () => ({
  default: ({ href, children, ...r }: { href: string; children: ReactNode }) => (
    <a href={href} {...r}>
      {children}
    </a>
  ),
}));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }),
  usePathname: () => "/admin",
}));
vi.mock("@/hooks/useAlertsRealtime", () => ({ useAlertsRealtime: () => undefined }));

import { DashboardClient } from "@/app/admin/(protected)/dashboard/_client";
import { IncidentsClient } from "@/app/admin/(protected)/incidents/_client";
import { PlatformAdminsClient } from "@/app/admin/(protected)/platform-admins/_client";
import { TenantsClient } from "@/app/admin/(protected)/tenants/_client";
import { UsersClient } from "@/app/admin/(protected)/users/_client";

const agora = new Date().toISOString();

const INCIDENTES = {
  data: [
    { id: "i1", organization_id: null, type: "worker_fila", severity: "critical", payload: {}, status: "open", acknowledged_at: null, acknowledged_by: null, resolved_at: null, resolved_by: null, resolution_note: null, created_at: agora, updated_at: agora, tenant_name: "Souza Imóveis", tenant_slug: "souza" },
    { id: "i2", organization_id: null, type: "ia_lenta", severity: "warning", payload: {}, status: "open", acknowledged_at: null, acknowledged_by: null, resolved_at: null, resolved_by: null, resolution_note: null, created_at: agora, updated_at: agora, tenant_name: null, tenant_slug: null },
  ],
  meta: { has_more: false },
};

const EMPRESAS = {
  data: [
    { id: "t1", slug: "clinica", display_name: "Clínica Bem Estar", legal_name: null, cnpj: null, status: "active", onboarded_at: agora, suspended_at: null, suspended_kind: null, created_at: agora, user_count: [{ count: 12 }], conversations_count: [{ count: 3 }] },
    { id: "t2", slug: "studio", display_name: "Studio Corpo", legal_name: null, cnpj: null, status: "suspended", onboarded_at: agora, suspended_at: agora, suspended_kind: "administrativa", created_at: agora, user_count: [{ count: 2 }], conversations_count: [{ count: 0 }] },
  ],
  meta: { has_more: false },
};

const USUARIOS = {
  data: [
    { user_id: "u1", organization_id: "o1", role: "admin", accepted_at: agora, revoked_at: null, tenant_name: "Clínica Bem Estar", tenant_slug: "clinica", email: "helena@clinica.com", full_name: "Helena Prado", last_sign_in_at: agora, created_at: agora },
    { user_id: "u2", organization_id: "o1", role: "agent", accepted_at: null, revoked_at: null, tenant_name: "Clínica Bem Estar", tenant_slug: "clinica", email: "bruno@clinica.com", full_name: "Bruno Tavares", last_sign_in_at: null, created_at: agora },
  ],
  meta: { has_more: false },
};

const ADMINS = {
  data: [
    { id: "a1", user_id: "x1", user_email: "filipe@h.com", user_name: "Filipe Oliveira", granted_by: null, granted_by_email: null, granted_at: agora, scope: "platform", mfa_required: true, reason: "dono", revoked_at: null, revoked_by: null, revoked_by_email: null, revoke_reason: null },
    { id: "a2", user_id: "x2", user_email: "diego@h.com", user_name: "Diego Martins", granted_by: null, granted_by_email: null, granted_at: agora, scope: null, mfa_required: false, reason: null, revoked_at: agora, revoked_by: null, revoked_by_email: null, revoke_reason: null },
  ],
};

const KPIS = {
  data: {
    tenants_active: 42,
    conv_pending_10min: 0,
    waha_ban_alerts: 0,
    lgpd_at_risk: 0,
    ai_budget_warnings: 1,
    alerts: [
      { id: "al1", severity: "warning", kind: "ai_budget", tenant_id: "t1", tenant_name: "CBEXS", message: "Usou 91%", link: "/admin/tenants/t1", created_at: agora },
    ],
  },
};

function envolver(ui: ReactNode, ligado: boolean) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const miolo = <QueryClientProvider client={qc}>{ui}</QueryClientProvider>;
  return render(ligado ? <ProvedorDoRedesign ligado>{miolo}</ProvedorDoRedesign> : miolo);
}

beforeEach(() => {
  apiGet.mockReset();
  apiGet.mockImplementation(async (url: string) => {
    if (url.includes("/admin/incidents")) return INCIDENTES;
    if (url.includes("/admin/tenants")) return EMPRESAS;
    if (url.includes("/admin/users")) return USUARIOS;
    if (url.includes("/admin/platform-admins")) return ADMINS;
    if (url.includes("/admin/dashboard/kpis")) return KPIS;
    return { data: [] };
  });
});
afterEach(cleanup);

describe("Incidentes — onda 7", () => {
  it("desligado: a tela de sempre (selects, sem pílulas, sem busca)", async () => {
    envolver(<IncidentsClient />, false);
    await screen.findByText("worker_fila");
    expect(screen.queryByRole("searchbox")).toBeNull();
    expect(document.querySelector("[data-rd-lupa]")).toBeNull();
    expect(screen.queryByRole("button", { name: /Crítico/ })).toBeNull();
    expect(document.querySelector("[data-rd-faixa]")).toBeNull();
  });

  it("ligado: resumo no cabeçalho, busca com lupa, pílulas com contador e 'N de N'", async () => {
    envolver(<IncidentsClient />, true);
    await screen.findByText("worker_fila");
    expect(screen.getByRole("heading", { name: "Incidentes" })).toBeTruthy();
    expect(screen.getByText("O que deu errado nos serviços e como foi resolvido.")).toBeTruthy();
    expect(document.querySelector("[data-rd-faixa='lista']")).toBeTruthy();
    expect(document.querySelector("[data-rd-lista='resumo-compacto']")).toBeTruthy();
    expect(document.querySelector("[data-rd-lupa='campo']")).toBeTruthy();
    expect(screen.getByRole("button", { name: /Todos\s*2/ })).toBeTruthy();
    expect(screen.getByRole("button", { name: /Crítico\s*1/ })).toBeTruthy();
    expect(screen.getByText("2 de 2 incidentes")).toBeTruthy();
    expect(screen.getAllByRole("columnheader").map((c) => c.textContent)).toEqual([
      "Incidente", "Empresa", "Gravidade", "Início", "Duração", "Status", "",
    ]);
    // a pílula refina as linhas carregadas
    fireEvent.click(screen.getByRole("button", { name: /Crítico\s*1/ }));
    expect(screen.queryByText("ia_lenta")).toBeNull();
    expect(screen.getByText("1 de 2 incidentes")).toBeTruthy();
    // o filtro de status do servidor continua alcançável
    expect(screen.getAllByRole("combobox").length).toBeGreaterThan(0);
  });
});

describe("Empresas — onda 7", () => {
  it("desligado: a tela de sempre", async () => {
    envolver(<TenantsClient />, false);
    await screen.findByText("Clínica Bem Estar");
    expect(screen.getByRole("heading", { name: "Tenants" })).toBeTruthy();
    expect(document.querySelector("[data-rd-lupa]")).toBeNull();
    expect(screen.queryByText(/de 2 tenants/)).toBeNull();
  });

  it("ligado: lupa, pílulas por estado, avatar na 1ª coluna e ações preservadas", async () => {
    envolver(<TenantsClient />, true);
    await screen.findByText("Clínica Bem Estar");
    expect(screen.getByRole("heading", { name: "Empresas" })).toBeTruthy();
    expect(document.querySelector("[data-rd-lupa='campo']")).toBeTruthy();
    expect(screen.getByRole("button", { name: /Todos\s*2/ })).toBeTruthy();
    expect(screen.getByRole("button", { name: /Suspenso\s*1/ })).toBeTruthy();
    expect(screen.getByText("2 de 2 tenants")).toBeTruthy();
    expect(document.querySelector("[data-rd-plataforma='avatar']")?.textContent).toBe("CE");
    expect(screen.getByRole("link", { name: /Novo tenant/ })).toBeTruthy();
    expect(screen.getByTestId("excluir-organizacao-t2")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /Suspenso\s*1/ }));
    expect(screen.queryByText("Clínica Bem Estar")).toBeNull();
    expect(screen.getByText("1 de 2 tenants")).toBeTruthy();
  });
});

describe("Usuários — onda 7", () => {
  it("desligado: a tela de sempre (input simples, sem pílulas)", async () => {
    envolver(<UsersClient />, false);
    await screen.findByText("Helena Prado");
    expect(document.querySelector("[data-rd-lupa]")).toBeNull();
    expect(screen.queryByText(/de 2 pessoas/)).toBeNull();
  });

  it("ligado: pílulas Ativo / Convite pendente, selos e filtros de servidor mantidos", async () => {
    envolver(<UsersClient />, true);
    await screen.findByText("Helena Prado");
    expect(document.querySelector("[data-rd-lupa='campo']")).toBeTruthy();
    expect(screen.getByRole("button", { name: /Convite pendente\s*1/ })).toBeTruthy();
    expect(screen.getByText("2 de 2 pessoas")).toBeTruthy();
    expect(screen.getByRole("combobox", { name: "Filtrar por tenant" })).toBeTruthy();
    expect(screen.getByRole("combobox", { name: "Filtrar por role" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /Convite pendente\s*1/ }));
    expect(screen.queryByText("Helena Prado")).toBeNull();
    expect(screen.getByText("Bruno Tavares")).toBeTruthy();
  });
});

describe("Admins da plataforma — onda 7", () => {
  it("desligado: aviso do DBA como cartão e tabela de sempre", async () => {
    envolver(<PlatformAdminsClient />, false);
    await screen.findByText("filipe@h.com");
    expect(screen.getByRole("heading", { name: "Platform Admins" })).toBeTruthy();
    expect(document.querySelector("[data-rd-plataforma='faixa-info']")).toBeNull();
    expect(document.querySelector("[data-rd-lupa]")).toBeNull();
  });

  it("ligado: aviso vira faixa, só leitura (sem botão de adicionar), pílulas Ativo/Revogado", async () => {
    envolver(<PlatformAdminsClient />, true);
    await screen.findByText("Filipe Oliveira");
    expect(screen.getByRole("heading", { name: "Admins da plataforma" })).toBeTruthy();
    const faixa = document.querySelector("[data-rd-plataforma='faixa-info']") as HTMLElement;
    expect(faixa).toBeTruthy();
    expect(within(faixa).getByRole("note")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Adicionar/i })).toBeNull();
    expect(screen.getByRole("button", { name: /Todos\s*2/ })).toBeTruthy();
    expect(screen.getByRole("button", { name: /Revogado\s*1/ })).toBeTruthy();
    expect(screen.getByText("2 de 2 admins")).toBeTruthy();
    fireEvent.change(screen.getByRole("searchbox"), { target: { value: "diego" } });
    expect(screen.queryByText("Filipe Oliveira")).toBeNull();
    expect(screen.getByText("1 de 2 admins")).toBeTruthy();
  });
});

describe("Painel — onda 7", () => {
  it("desligado: título de sempre, sem faixa", async () => {
    envolver(<DashboardClient />, false);
    await screen.findByText("Alertas ativos");
    expect(screen.getByRole("heading", { name: "Dashboard" })).toBeTruthy();
    expect(document.querySelector("[data-rd-faixa]")).toBeNull();
  });

  it("ligado: cabeçalho de ponta a ponta 'Painel', cartões e alertas preservados", async () => {
    envolver(<DashboardClient />, true);
    await screen.findByText("Alertas ativos");
    expect(screen.getByRole("heading", { name: "Painel" })).toBeTruthy();
    expect(document.querySelector("[data-rd-faixa='tela']")).toBeTruthy();
    expect(document.querySelector("[data-rd-faixa='cabecalho']")).toBeTruthy();
    expect(screen.getByText("Tenants Ativos")).toBeTruthy();
    expect(screen.getByText("CBEXS")).toBeTruthy();
  });
});
