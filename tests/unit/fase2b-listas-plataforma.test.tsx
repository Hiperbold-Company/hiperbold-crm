/**
 * FASE 2b — as colunas e KPIs novos das listas de `/admin` (redesign ligado).
 *
 * Prova o que a tela MOSTRA a partir do dado que a rota entrega: Plano e
 * Conexões em Empresas, 2 etapas em Usuários e Admins, último acesso em Admins,
 * nome do ator na Auditoria, titular na LGPD e o tempo médio de resolução nos
 * Incidentes. NÃO prova a aparência (jsdom não pinta). O 403 de cada rota está
 * nos testes de rota ao lado de cada uma.
 */
import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { TooltipProvider } from "@/components/ui/tooltip";
import { ProvedorDoRedesign } from "@/lib/redesign/contexto";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: vi.fn(), push: vi.fn(), refresh: vi.fn() }),
  usePathname: () => "/admin",
  useSearchParams: () => new URLSearchParams(""),
}));
vi.mock("@/components/admin/tenants/TenantRowActions", () => ({ TenantRowActions: () => null }));
vi.mock("@/components/admin/tenants/ExcluirOrganizacaoDialog", () => ({ ExcluirOrganizacaoDialog: () => null }));

import {
  AdminsDaPlataformaLigado,
  EmpresasLigado,
  IncidentesLigado,
  tempoMedioDeResolucaoMs,
  UsuariosLigado,
} from "@/components/admin/redesign/ListasDaPlataforma";
import { AuditTable } from "@/components/admin/audit/AuditTable";
import { LgpdRequestsTable } from "@/components/admin/lgpd/LgpdRequestsTable";
import type { AdminAuditRow } from "@/hooks/useAdminAuditLog";
import type { AdminIncidentRow } from "@/hooks/useAdminIncidents";
import type { AdminLgpdRequest } from "@/hooks/useAdminLGPDRequests";
import type { PlatformAdminEntry } from "@/hooks/useAdminPlatformAdmins";
import type { AdminTenantRow } from "@/hooks/useAdminTenants";
import type { AdminUserRow } from "@/hooks/useAdminUsers";

afterEach(cleanup);

const pag = { carregando: false, temMais: false, buscandoMais: false, aoCarregarMais: () => undefined };
const ligado = (filho: React.ReactNode) =>
  render(
    <TooltipProvider>
      <ProvedorDoRedesign ligado>{filho}</ProvedorDoRedesign>
    </TooltipProvider>,
  );
const cabecalhos = () => screen.getAllByRole("columnheader").map((c) => c.textContent);

/** As células de uma linha, pelo texto do cabeçalho da coluna. */
function celula(linha: HTMLElement, titulo: string): string {
  const i = cabecalhos().indexOf(titulo);
  expect(i, `coluna "${titulo}" existe`).toBeGreaterThanOrEqual(0);
  return within(linha).getAllByRole("cell")[i]!.textContent ?? "";
}

function empresa(id: string, nome: string, extra: Partial<AdminTenantRow> = {}): AdminTenantRow {
  return {
    id,
    slug: nome.toLowerCase(),
    display_name: nome,
    legal_name: null,
    cnpj: null,
    status: "active",
    onboarded_at: "2026-01-01T00:00:00Z",
    suspended_at: null,
    suspended_kind: null,
    created_at: "2026-01-01T00:00:00Z",
    user_count: [{ count: 3 }],
    conversations_count: [{ count: 9 }],
    ...extra,
  };
}

describe("Empresas — Plano e Conexões (E12, E13)", () => {
  it("mostra o plano e o número de conexões de cada empresa", () => {
    ligado(
      <EmpresasLigado
        {...pag}
        aoBuscar={() => undefined}
        linhas={[
          empresa("1", "Alfa", { plan_name: "Pro", connections_count: 4 }),
          empresa("2", "Beta", { plan_name: "Ilimitado", connections_count: 0 }),
        ]}
      />,
    );

    const alfa = screen.getByText("Alfa").closest("tr") as HTMLElement;
    const beta = screen.getByText("Beta").closest("tr") as HTMLElement;
    expect(celula(alfa, "Plano")).toContain("Pro");
    expect(celula(alfa, "Conexões")).toBe("4");
    expect(celula(beta, "Plano")).toContain("Ilimitado");
    expect(celula(beta, "Conexões")).toBe("0");
  });

  it("dado que a rota não conseguiu ler aparece como traço, não como zero inventado", () => {
    ligado(
      <EmpresasLigado
        {...pag}
        aoBuscar={() => undefined}
        linhas={[empresa("1", "Alfa", { plan_name: null })]}
      />,
    );

    const alfa = screen.getByText("Alfa").closest("tr") as HTMLElement;
    expect(celula(alfa, "Plano")).toBe("—");
    expect(celula(alfa, "Conexões")).toBe("—");
  });
});

describe("Empresas — Assinatura", () => {
  it("mostra o rótulo da assinatura (ativa, em avaliação, isenta) e traço quando não leu", () => {
    ligado(
      <EmpresasLigado
        {...pag}
        aoBuscar={() => undefined}
        linhas={[
          empresa("1", "Alfa", { assinatura_estado: "ativa", assinatura_plano: "Pro" }),
          empresa("2", "Beta", { assinatura_estado: "avaliacao" }),
          empresa("3", "Gama", { assinatura_estado: "isenta" }),
          empresa("4", "Delta", { assinatura_estado: null }),
        ]}
      />,
    );

    const linha = (n: string) => screen.getByText(n).closest("tr") as HTMLElement;
    expect(cabecalhos()).toContain("Assinatura");
    expect(celula(linha("Alfa"), "Assinatura")).toBe("Ativa");
    expect(celula(linha("Beta"), "Assinatura")).toBe("Em avaliação");
    expect(celula(linha("Gama"), "Assinatura")).toBe("Isenta");
    expect(celula(linha("Delta"), "Assinatura")).toBe("—");
  });
});

describe("Usuários — 2 etapas (E14)", () => {
  const usuario = (id: string, nome: string, has_mfa: boolean): AdminUserRow => ({
    user_id: id,
    organization_id: "o1",
    role: "agent",
    accepted_at: "2026-01-01T00:00:00Z",
    revoked_at: null,
    tenant_name: "Org",
    tenant_slug: "org",
    email: `${nome.toLowerCase()}@exemplo.com`,
    full_name: nome,
    last_sign_in_at: null,
    has_mfa,
    created_at: "2026-01-01T00:00:00Z",
  });

  it("diz Sim para quem tem verificação em 2 etapas e Não para quem não tem", () => {
    ligado(
      <UsuariosLigado
        {...pag}
        aoBuscar={() => undefined}
        filtroDeServidor={null}
        linhas={[usuario("u1", "Ana", true), usuario("u2", "Beto", false)]}
      />,
    );

    expect(celula(screen.getByText("Ana").closest("tr") as HTMLElement, "2 etapas")).toContain("Sim");
    expect(celula(screen.getByText("Beto").closest("tr") as HTMLElement, "2 etapas")).toContain("Não");
  });
});

describe("Admins — 2 etapas e último acesso (E15, E16)", () => {
  const admin = (id: string, nome: string, extra: Partial<PlatformAdminEntry>): PlatformAdminEntry => ({
    id,
    user_id: id,
    user_email: `${nome.toLowerCase()}@exemplo.com`,
    user_name: nome,
    granted_by: null,
    granted_by_email: null,
    granted_at: "2026-01-01T00:00:00Z",
    scope: "full",
    mfa_required: true,
    has_mfa: false,
    last_sign_in_at: null,
    reason: null,
    revoked_at: null,
    revoked_by: null,
    revoked_by_email: null,
    revoke_reason: null,
    ...extra,
  });

  it("mostra se tem 2 etapas e o último acesso; sem acesso registrado, traço", () => {
    ligado(
      <AdminsDaPlataformaLigado
        carregando={false}
        erro={false}
        linhas={[
          admin("a1", "Clara", { has_mfa: true, last_sign_in_at: new Date(Date.now() - 3600_000).toISOString() }),
          admin("a2", "Davi", { has_mfa: false }),
        ]}
      />,
    );

    const clara = screen.getByText("Clara").closest("tr") as HTMLElement;
    const davi = screen.getByText("Davi").closest("tr") as HTMLElement;
    expect(celula(clara, "2 etapas")).toContain("Sim");
    expect(celula(clara, "Último acesso")).not.toBe("—");
    expect(celula(davi, "2 etapas")).toContain("Não");
    expect(celula(davi, "Último acesso")).toBe("—");
  });
});

describe("Incidentes — tempo médio de resolução (E11)", () => {
  const inc = (id: string, criado: string, resolvido: string | null): AdminIncidentRow => ({
    id,
    organization_id: null,
    type: `tipo-${id}`,
    severity: "warning",
    payload: {},
    status: resolvido ? "resolved" : "open",
    acknowledged_at: null,
    acknowledged_by: null,
    resolved_at: resolvido,
    resolved_by: null,
    resolution_note: null,
    created_at: criado,
    updated_at: criado,
    tenant_name: null,
    tenant_slug: null,
  });

  it("a média usa só os incidentes que têm abertura E fechamento", () => {
    const linhas = [
      inc("1", "2026-11-01T10:00:00Z", "2026-11-01T11:00:00Z"), // 1 h
      inc("2", "2026-11-02T10:00:00Z", "2026-11-02T13:00:00Z"), // 3 h
      inc("3", "2026-11-03T10:00:00Z", null), // aberto: fora da média
    ];
    expect(tempoMedioDeResolucaoMs(linhas)).toBe(2 * 3600_000);
  });

  it("sem nenhum incidente resolvido não há média (null), nunca zero", () => {
    expect(tempoMedioDeResolucaoMs([inc("1", "2026-11-03T10:00:00Z", null)])).toBeNull();
    expect(tempoMedioDeResolucaoMs([])).toBeNull();
  });

  it("fechamento antes da abertura (dado ruim) não entra na média", () => {
    expect(tempoMedioDeResolucaoMs([inc("1", "2026-11-03T10:00:00Z", "2026-11-03T09:00:00Z")])).toBeNull();
  });

  it("o KPI aparece no cabeçalho: valor medido, ou traço quando não há resolvidos", () => {
    const { unmount } = ligado(
      <IncidentesLigado
        {...pag}
        filtroDeServidor={null}
        linhas={[inc("1", "2026-11-01T10:00:00Z", "2026-11-01T12:00:00Z")]}
      />,
    );
    const kpi = screen.getByText("Tempo médio para resolver").closest("li, div, span") as HTMLElement;
    expect(kpi.parentElement?.textContent).toMatch(/2/);
    unmount();

    ligado(<IncidentesLigado {...pag} filtroDeServidor={null} linhas={[inc("2", "2026-11-01T10:00:00Z", null)]} />);
    const kpiVazio = screen.getByText("Tempo médio para resolver").parentElement as HTMLElement;
    expect(kpiVazio.textContent).toContain("—");
  });
});

describe("Auditoria — nome do ator (E18)", () => {
  const evento = (id: string, extra: Partial<AdminAuditRow>): AdminAuditRow => ({
    id,
    organization_id: null,
    action: "tenant.updated",
    actor_user_id: "9f8e7d6c-0000-4000-8000-000000000000",
    resource_type: null,
    resource_id: null,
    metadata: {},
    request_id: null,
    created_at: "2026-11-27T10:00:00Z",
    acting_as_platform_admin: true,
    bypassed_rls: true,
    organizations: null,
    ...extra,
  });

  it("o nome vai SEMPRE junto do id curto (8 caracteres), com o id inteiro no title — nome é editável pela pessoa", () => {
    ligado(
      <AuditTable
        data={[
          evento("1", { actor_name: "Ana Souza" }),
          evento("2", { actor_email_masked: "b**@exemplo.com" }),
          evento("3", {}),
        ]}
      />,
    );

    const atores = screen.getAllByTestId("audit-ator").map((n) => n.textContent);
    expect(atores).toEqual(["Ana Souza · 9f8e7d6c", "b**@exemplo.com · 9f8e7d6c", "9f8e7d6c"]);
    for (const n of screen.getAllByTestId("audit-ator")) {
      expect(n.getAttribute("title")).toBe("9f8e7d6c-0000-4000-8000-000000000000");
    }
  });
});

describe("LGPD — titular (E20)", () => {
  const pedido = (id: string, extra: Partial<AdminLgpdRequest>): AdminLgpdRequest => ({
    id,
    organization_id: "o1",
    request_type: "redact",
    status: "received",
    received_at: "2026-11-20T10:00:00Z",
    due_at: "2026-12-05",
    completed_at: null,
    contact_id: "c1",
    external_customer_id: null,
    attempts: 0,
    emergency: false,
    scope: "contact",
    error_message: null,
    tenant_name: "Org",
    tenant_slug: "org",
    risk_level: "ok",
    ...extra,
  });

  it("mostra o nome do titular; sem nome, traço", () => {
    ligado(
      <LgpdRequestsTable
        data={[pedido("p1", { contact_name: "Ana Souza" }), pedido("p2", { contact_name: null })]}
      />,
    );

    const titulares = screen.getAllByTestId("lgpd-titular").map((n) => n.textContent);
    expect(titulares).toEqual(["Ana Souza", "—"]);
  });

  it("com o redesign desligado a tabela de antes não ganha coluna", () => {
    render(
      <TooltipProvider>
        <LgpdRequestsTable data={[pedido("p1", { contact_name: "Ana Souza" })]} />
      </TooltipProvider>,
    );

    expect(screen.queryByTestId("lgpd-titular")).toBeNull();
    expect(cabecalhos()).not.toContain("Titular");
  });
});
