import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
vi.mock("@/app/actions/admin/exclusoes", () => ({ cancelarExclusao: vi.fn(), excluirAgora: vi.fn(), programarExclusao: vi.fn() }));

import { programarExclusao } from "@/app/actions/admin/exclusoes";
import { FormularioDeProgramar, ListaDeExclusoes } from "@/app/admin/(protected)/sistema/exclusoes/_client";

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

describe("programar pela tela de Exclusões", () => {
  it("assinatura em dia: abre a confirmação própria, e só ela programa", async () => {
    const programar = vi.mocked(programarExclusao);
    programar.mockResolvedValueOnce({ ok: false, error: "em dia", assinatura: "avaliacao" });
    programar.mockResolvedValueOnce({ ok: true, excluirEm: "2027-03-10T05:00:00.000Z", adiadaPeloPrazo: false });
    render(<FormularioDeProgramar organizacoes={[{ id: "a", empresa: "Empresa a" }]} />);
    fireEvent.change(screen.getByTestId("programar-exclusao-organizacao"), { target: { value: "a" } });
    fireEvent.change(screen.getByTestId("programar-exclusao-data"), { target: { value: "2027-03-10" } });
    fireEvent.click(screen.getByTestId("programar-exclusao"));
    const confirmar = await screen.findByTestId("confirmar-programar-com-assinatura-valendo");
    expect(screen.getByText("Programar a exclusão de Empresa a?")).toBeInTheDocument();
    expect(screen.getByRole("alertdialog")).toHaveTextContent(
      "Esta empresa está no período de avaliação. Os dados serão excluídos em 10/03/2027.",
    );
    expect(programar).toHaveBeenLastCalledWith({ organizationId: "a", data: "2027-03-10", confirmarAssinaturaValendo: false });
    await waitFor(() => expect(confirmar).toBeEnabled());
    fireEvent.click(confirmar);
    await waitFor(() => expect(screen.queryByTestId("confirmar-programar-com-assinatura-valendo")).toBeNull());
    expect(programar).toHaveBeenLastCalledWith({ organizationId: "a", data: "2027-03-10", confirmarAssinaturaValendo: true, assinaturaVista: "avaliacao" });
  });

  it("prazo extra adia: a confirmação mostra a data que vai valer, e não a escolhida", async () => {
    const programar = vi.mocked(programarExclusao);
    programar.mockResolvedValueOnce({ ok: false, error: "em dia", assinatura: "atrasada", primeiraDataPeloPrazo: "2027-04-20" });
    render(<FormularioDeProgramar organizacoes={[{ id: "a", empresa: "Empresa a" }]} />);
    fireEvent.change(screen.getByTestId("programar-exclusao-organizacao"), { target: { value: "a" } });
    fireEvent.change(screen.getByTestId("programar-exclusao-data"), { target: { value: "2027-03-10" } });
    fireEvent.click(screen.getByTestId("programar-exclusao"));
    const janela = await screen.findByRole("alertdialog");
    expect(janela).toHaveTextContent("serão excluídos em 20/04/2027");
    expect(janela).toHaveTextContent("a exclusão só vale 31 dias depois");
    expect(janela).not.toHaveTextContent("10/03/2027");
  });
});
