/**
 * O cartão do link de pagamento na aba Plano (migration 1266): o link aparece UMA vez, na volta do "Gerar",
 * com o botão de copiar; antes e depois, só "link ativo desde DD/MM". A server action é a borda (rede).
 */
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const gerar = vi.fn();
const revogar = vi.fn();
vi.mock("@/app/actions/admin/linkDePagamento", () => ({
  gerarLinkDePagamentoDaEmpresa: (...a: unknown[]) => gerar(...a),
  revogarLinkDePagamentoDaEmpresa: (...a: unknown[]) => revogar(...a),
}));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

import { LinkDePagamentoDoPlano } from "./LinkDePagamentoDoPlano";

const ORG = "11111111-1111-4111-8111-111111111111";
const LINK = "https://crm.exemplo.com/pagar/AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";

beforeEach(() => {
  gerar.mockReset();
  revogar.mockReset();
});

describe("LinkDePagamentoDoPlano", () => {
  it("sem link: oferece gerar e não mostra endereço nenhum", () => {
    render(<LinkDePagamentoDoPlano organizationId={ORG} ativoDesde={null} leituraFalhou={false} provedor="stripe" podeEscrever />);
    expect(screen.getByTestId("sem-link")).toBeInTheDocument();
    expect(screen.getByTestId("gerar-link-de-pagamento")).toHaveTextContent("Gerar link de pagamento");
    expect(screen.queryByTestId("link-gerado")).toBeNull();
  });

  it("link vivo vindo do servidor: só 'ativo desde DD/MM', sem o endereço (o código não é recuperável)", () => {
    render(
      <LinkDePagamentoDoPlano organizationId={ORG} ativoDesde="2026-12-18T15:00:00Z" leituraFalhou={false} provedor="stripe" podeEscrever />,
    );
    expect(screen.getByTestId("link-ativo-desde")).toHaveTextContent(/Link ativo desde \d{2}\/12\./);
    expect(screen.queryByRole("textbox")).toBeNull();
    expect(screen.getByTestId("gerar-link-de-pagamento")).toHaveTextContent("Gerar novo");
    expect(screen.getByTestId("revogar-link-de-pagamento")).toBeInTheDocument();
  });

  it("gerar mostra o link uma vez, com copiar, para a empresa do path", async () => {
    gerar.mockResolvedValue({ ok: true, link: LINK, criadoEm: "2026-12-18T15:00:00Z" });
    render(<LinkDePagamentoDoPlano organizationId={ORG} ativoDesde={null} leituraFalhou={false} provedor="stripe" podeEscrever />);
    await act(async () => fireEvent.click(screen.getByTestId("gerar-link-de-pagamento")));
    await waitFor(() => expect(screen.getByTestId("link-gerado")).toBeInTheDocument());
    expect(gerar).toHaveBeenCalledWith({ organizationId: ORG });
    expect(screen.getByDisplayValue(LINK)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Copiar link de pagamento" })).toBeInTheDocument();
  });

  it("revogar some com o link e volta a 'nenhum link ativo'", async () => {
    revogar.mockResolvedValue({ ok: true, revogados: 1 });
    render(
      <LinkDePagamentoDoPlano organizationId={ORG} ativoDesde="2026-12-18T15:00:00Z" leituraFalhou={false} provedor="stripe" podeEscrever />,
    );
    await act(async () => fireEvent.click(screen.getByTestId("revogar-link-de-pagamento")));
    await waitFor(() => expect(screen.getByTestId("sem-link")).toBeInTheDocument());
    expect(revogar).toHaveBeenCalledWith({ organizationId: ORG });
  });

  it("empresa do Asaas: diz que o link é só da Stripe e não oferece gerar", () => {
    render(<LinkDePagamentoDoPlano organizationId={ORG} ativoDesde={null} leituraFalhou={false} provedor="asaas" podeEscrever />);
    expect(screen.getByTestId("link-so-stripe")).toBeInTheDocument();
    expect(screen.queryByTestId("gerar-link-de-pagamento")).toBeNull();
  });

  it("suporte só leitura e leitura que falhou não oferecem escrita", () => {
    const { unmount } = render(
      <LinkDePagamentoDoPlano organizationId={ORG} ativoDesde={null} leituraFalhou={false} provedor="stripe" podeEscrever={false} />,
    );
    expect(screen.queryByTestId("gerar-link-de-pagamento")).toBeNull();
    unmount();
    render(<LinkDePagamentoDoPlano organizationId={ORG} ativoDesde={null} leituraFalhou provedor="stripe" podeEscrever />);
    expect(screen.queryByTestId("gerar-link-de-pagamento")).toBeNull();
  });

  it("empresa sem administrador: avisa que o pagamento pelo link não funciona; com administrador, o aviso some", () => {
    const props = { organizationId: ORG, ativoDesde: null, leituraFalhou: false, provedor: "stripe" as const, podeEscrever: true };
    const { rerender } = render(<LinkDePagamentoDoPlano {...props} semAdmin />);
    expect(screen.getByTestId("link-sem-admin")).toHaveTextContent("ainda não tem um administrador com acesso");
    rerender(<LinkDePagamentoDoPlano {...props} semAdmin={false} />);
    expect(screen.queryByTestId("link-sem-admin")).toBeNull();
  });
});
