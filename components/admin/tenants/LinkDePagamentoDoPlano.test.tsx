/**
 * O cartão do link de pagamento na aba Plano (migration 1266): o link aparece UMA vez, na volta do "Gerar",
 * com o botão de copiar; antes e depois, só "link ativo desde DD/MM". A server action é a borda (rede).
 */
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const gerar = vi.fn();
const revogar = vi.fn();
const salvar = vi.fn();
vi.mock("@/app/actions/admin/linkDePagamento", () => ({
  gerarLinkDePagamentoDaEmpresa: (...a: unknown[]) => gerar(...a),
  revogarLinkDePagamentoDaEmpresa: (...a: unknown[]) => revogar(...a),
  salvarEmailDeCobrancaDoLink: (...a: unknown[]) => salvar(...a),
}));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

import { LinkDePagamentoDoPlano } from "./LinkDePagamentoDoPlano";

const ORG = "11111111-1111-4111-8111-111111111111";
const LINK = "https://crm.exemplo.com/pagar/AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";

beforeEach(() => {
  gerar.mockReset();
  revogar.mockReset();
  salvar.mockReset();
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
    expect(screen.getAllByRole("textbox")).toEqual([screen.getByLabelText("E-mail de cobrança")]);
    expect(screen.getByTestId("gerar-link-de-pagamento")).toHaveTextContent("Gerar novo");
    expect(screen.getByTestId("revogar-link-de-pagamento")).toBeInTheDocument();
  });

  it("gerar mostra o link uma vez, com copiar, para a empresa do path", async () => {
    gerar.mockResolvedValue({ ok: true, link: LINK, criadoEm: "2026-12-18T15:00:00Z" });
    render(<LinkDePagamentoDoPlano organizationId={ORG} ativoDesde={null} leituraFalhou={false} provedor="stripe" podeEscrever />);
    fireEvent.change(screen.getByLabelText("E-mail de cobrança"), { target: { value: " Financeiro@Cliente.com " } });
    await act(async () => fireEvent.click(screen.getByTestId("gerar-link-de-pagamento")));
    await waitFor(() => expect(screen.getByTestId("link-gerado")).toBeInTheDocument());
    expect(gerar).toHaveBeenCalledWith({ organizationId: ORG, email: "financeiro@cliente.com" });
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

  const base = { organizationId: ORG, ativoDesde: null, leituraFalhou: false, provedor: "stripe" as const, podeEscrever: true };
  const vivo = { ...base, ativoDesde: "2026-12-18T15:00:00Z" };
  const campo = () => screen.getByLabelText("E-mail de cobrança") as HTMLInputElement;

  it("uma sugestão só: o campo já vem preenchido", () => {
    render(<LinkDePagamentoDoPlano {...base} sugestoesDeEmail={["ana@cliente.com"]} />);
    expect(campo()).toHaveValue("ana@cliente.com");
    expect(campo()).toHaveAttribute("type", "email");
    expect(campo()).toHaveAccessibleDescription(/cadastro do cliente na Stripe/);
  });

  it("várias sugestões: vazio, e clicar numa preenche", () => {
    render(<LinkDePagamentoDoPlano {...base} sugestoesDeEmail={["ana@cliente.com", "bia@cliente.com"]} />);
    expect(campo()).toHaveValue("");
    fireEvent.click(screen.getByRole("button", { name: "bia@cliente.com" }));
    expect(campo()).toHaveValue("bia@cliente.com");
  });

  it("sem e-mail válido não gera: mostra o erro ligado ao campo e não chama o servidor", () => {
    render(<LinkDePagamentoDoPlano {...base} />);
    for (const valor of ["", "sem-arroba"]) {
      fireEvent.change(campo(), { target: { value: valor } });
      fireEvent.click(screen.getByTestId("gerar-link-de-pagamento"));
      expect(screen.getByRole("alert")).toHaveTextContent("Informe um e-mail válido.");
      expect(campo()).toHaveAttribute("aria-invalid", "true");
      expect(campo()).toHaveFocus();
    }
    expect(gerar).not.toHaveBeenCalled();
  });

  it("link vivo: mostra o e-mail dele (não a sugestão) e 'Salvar e-mail' troca sem gerar outro link", async () => {
    salvar.mockResolvedValue({ ok: true, email: "novo@cliente.com", stripeFalhou: false });
    render(<LinkDePagamentoDoPlano {...vivo} emailDeCobranca="ana@cliente.com" sugestoesDeEmail={["bia@cliente.com"]} />);
    expect(campo()).toHaveValue("ana@cliente.com");
    fireEvent.change(campo(), { target: { value: "novo@cliente.com" } });
    await act(async () => fireEvent.click(screen.getByTestId("salvar-email-de-cobranca")));
    expect(salvar).toHaveBeenCalledWith({ organizationId: ORG, email: "novo@cliente.com" });
    expect(gerar).not.toHaveBeenCalled();
    expect(screen.getByTestId("link-ativo-desde")).toBeInTheDocument();
    expect(screen.queryByTestId("email-sem-stripe")).toBeNull();
  });

  it("salvo no link, mas não na Stripe: avisa, o botão segue clicável e salvar de novo tira o aviso", async () => {
    salvar.mockResolvedValueOnce({ ok: true, email: "novo@cliente.com", stripeFalhou: true });
    salvar.mockResolvedValueOnce({ ok: true, email: "novo@cliente.com", stripeFalhou: false });
    render(<LinkDePagamentoDoPlano {...vivo} emailDeCobranca="ana@cliente.com" />);
    fireEvent.change(campo(), { target: { value: "novo@cliente.com" } });
    const botao = screen.getByTestId("salvar-email-de-cobranca");
    await act(async () => fireEvent.click(botao));
    await waitFor(() => expect(screen.getByTestId("email-sem-stripe")).toHaveTextContent("a Stripe não foi atualizada"));
    expect(botao).toBeEnabled();
    await act(async () => fireEvent.click(botao));
    await waitFor(() => expect(screen.queryByTestId("email-sem-stripe")).toBeNull());
    expect(salvar).toHaveBeenCalledTimes(2);
  });

  it("link vivo sem e-mail: não preenche sozinho com a sugestão; sem link, não há 'Salvar e-mail'", () => {
    const { unmount } = render(<LinkDePagamentoDoPlano {...vivo} sugestoesDeEmail={["ana@cliente.com"]} />);
    expect(campo()).toHaveValue("");
    unmount();
    render(<LinkDePagamentoDoPlano {...base} />);
    expect(screen.queryByTestId("salvar-email-de-cobranca")).toBeNull();
  });

  it("quem não pode escrever só vê o e-mail do link", () => {
    render(<LinkDePagamentoDoPlano {...vivo} podeEscrever={false} emailDeCobranca="ana@cliente.com" />);
    expect(screen.getByTestId("email-de-cobranca-salvo")).toHaveTextContent("ana@cliente.com");
    expect(screen.queryByRole("textbox")).toBeNull();
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("sem administrador, mas com e-mail no link: sem aviso; revogar traz o aviso de volta", async () => {
    revogar.mockResolvedValue({ ok: true, revogados: 1 });
    render(<LinkDePagamentoDoPlano {...vivo} semAdmin emailDeCobranca="ana@cliente.com" />);
    expect(screen.queryByTestId("link-sem-admin")).toBeNull();
    await act(async () => fireEvent.click(screen.getByTestId("revogar-link-de-pagamento")));
    await waitFor(() => expect(screen.getByTestId("link-sem-admin")).toHaveTextContent("Informe o e-mail de cobrança"));
  });
});
