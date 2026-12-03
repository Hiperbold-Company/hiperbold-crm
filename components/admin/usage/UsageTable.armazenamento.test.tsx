/**
 * Coluna Armazenamento da tabela de Uso da Plataforma (só no novo visual):
 * MB por empresa, limite e % quando há limite, "—" quando a leitura falhou e a
 * linha "Sem empresa".
 */
import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { UsageTenantRow } from "@/app/api/v1/admin/usage/route";

import { UsageTable } from "./UsageTable";

let redesign = true;
vi.mock("@/lib/redesign/contexto", () => ({ useRedesign: () => redesign }));
vi.mock("@/hooks/i18n/useT", () => ({ useT: () => (s: string) => s }));

function linha(over: Partial<UsageTenantRow> = {}): UsageTenantRow {
  return {
    organization_id: "o1",
    tenant_name: "Cliente A",
    tenant_slug: "a",
    messages_count: 0,
    ai_invocations_count: 0,
    ai_tokens_total: 0,
    ai_cost_cents: 0,
    conversations_count: 0,
    agent_name: null,
    armazenamento_mb: 12.5,
    armazenamento_limite_mb: null,
    armazenamento_pct: null,
    ...over,
  };
}

beforeEach(() => {
  redesign = true;
});

describe("UsageTable — armazenamento", () => {
  it("sem limite mostra só o uso em MB", () => {
    render(<UsageTable tenants={[linha()]} range="30d" />);

    expect(screen.getByText("Armazenamento")).toBeTruthy();
    expect(screen.getByTestId("armazenamento").textContent).toBe("12,5 MB");
  });

  it("com limite mostra o limite e a % usada", () => {
    render(
      <UsageTable
        tenants={[linha({ armazenamento_mb: 5, armazenamento_limite_mb: 20, armazenamento_pct: 25 })]}
        range="30d"
      />,
    );

    const texto = screen.getByTestId("armazenamento").textContent ?? "";
    expect(texto).toContain("5 MB");
    expect(texto).toContain("25%");
    expect(texto).toContain("20 MB");
  });

  it("leitura que falhou mostra '—'", () => {
    render(<UsageTable tenants={[linha({ armazenamento_mb: null })]} range="30d" />);

    expect(screen.queryByTestId("armazenamento")).toBeNull();
    expect(screen.getAllByText("—").length).toBeGreaterThan(0);
  });

  it("mostra a linha 'Sem empresa' quando há arquivos soltos", () => {
    render(<UsageTable tenants={[linha()]} range="30d" semEmpresaMb={3} />);

    expect(screen.getByTestId("armazenamento-sem-empresa").textContent).toContain("3 MB");
  });

  it("sem o novo visual a coluna não aparece", () => {
    redesign = false;
    render(<UsageTable tenants={[linha()]} range="30d" semEmpresaMb={3} />);

    expect(screen.queryByText("Armazenamento")).toBeNull();
    expect(screen.queryByTestId("armazenamento-sem-empresa")).toBeNull();
  });
});
