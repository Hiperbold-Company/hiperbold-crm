import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
vi.mock("@/app/actions/admin/exclusoes", () => ({ cancelarExclusao: vi.fn(), excluirAgora: vi.fn(), programarExclusao: vi.fn() }));

import { ListaDeExclusoes } from "@/app/admin/(protected)/sistema/exclusoes/_client";

const linha = (organizationId: string, estado: "programada" | "cancelada" | "executando") => ({
  organizationId,
  empresa: `Empresa ${organizationId}`,
  origem: "automatica" as const,
  motivo: "cancelada" as const,
  estado,
  excluirEm: "2027-02-10T05:00:00.000Z",
  fimDaAssinaturaEm: "2026-11-12T05:00:00.000Z",
  aviso30DiasEm: null,
  aviso7DiasEm: null,
});

describe("lista de exclusões do admin", () => {
  it("a que já começou aparece como 'Em andamento', nunca como 'Cancelada', e não oferece cancelar", () => {
    render(<ListaDeExclusoes exclusoes={[linha("a", "programada"), linha("b", "cancelada"), linha("c", "executando")]} />);
    expect(screen.getByTestId("exclusao-a")).toHaveTextContent("Programada");
    expect(screen.getByTestId("exclusao-b")).toHaveTextContent("Cancelada");
    expect(screen.getByTestId("exclusao-c")).toHaveTextContent("Em andamento");
    expect(screen.getByTestId("exclusao-c")).not.toHaveTextContent("Cancelada");
    expect(screen.queryByTestId("cancelar-exclusao-c")).toBeNull();
  });
});
