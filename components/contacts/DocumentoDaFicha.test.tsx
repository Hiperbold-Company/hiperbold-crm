/**
 * O DOCUMENTO NA FICHA DO CONTATO — cadastrado, visível só com motivo.
 *
 * Porte do upstream (#4865) adaptado: no fork o "Mostrar" pede um MOTIVO, que
 * vai no CORPO de `POST /contacts/:id/documento` e fica na linha da leitura na auditoria;
 * e o rótulo depois de revelar segue o TIPO do documento (migration 1020).
 *
 * CPF fictício (gerado pelo dígito verificador), nunca de pessoa real.
 */
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { ApiError } from "@/lib/api/types";

import { DocumentoDaFicha } from "./DocumentoDaFicha";

vi.mock("@/hooks/i18n/useT", () => ({ useT: () => (s: string) => s }));
const { get, post } = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn() }));
vi.mock("@/lib/api/client", () => ({ apiClient: { get, post } }));

const CONTATO = "33333333-3333-4333-8333-333333333333";
const CPF = "52998224725";

function pintar(props: Partial<Parameters<typeof DocumentoDaFicha>[0]> = {}) {
  render(
    <dl>
      <DocumentoDaFicha contatoId={CONTATO} temDocumento rotulo="CPF" podeVer paisComCpf {...props} />
    </dl>,
  );
}

async function pedirComMotivo(motivo: string) {
  const user = userEvent.setup();
  await user.click(screen.getByRole("button", { name: "Mostrar" }));
  await user.type(screen.getByRole("textbox"), motivo);
  return user;
}

beforeEach(() => {
  get.mockReset();
  post.mockReset();
});

describe("sem documento", () => {
  it("mostra o traço e não oferece Mostrar", () => {
    pintar({ temDocumento: false });
    expect(screen.getByText("CPF")).toBeInTheDocument();
    expect(screen.getByText("—")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Mostrar" })).not.toBeInTheDocument();
  });
});

describe("com documento", () => {
  it("diz que há documento sem pedir o número ao montar", () => {
    pintar();
    expect(screen.getByText("Cadastrado")).toBeInTheDocument();
    expect(get).not.toHaveBeenCalled();
    expect(post).not.toHaveBeenCalled();
  });

  it("Mostrar pede o motivo antes de qualquer pedido, e sem motivo válido não envia", async () => {
    pintar();
    const user = await pedirComMotivo("ab");
    expect(post).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Ver documento" })).toBeDisabled();
    await user.type(screen.getByRole("textbox"), "c");
    expect(screen.getByRole("button", { name: "Ver documento" })).toBeEnabled();
  });

  it("com motivo, chama a rota do documento com o motivo no CORPO e mostra o CPF com máscara", async () => {
    post.mockResolvedValue({ data: { cpf_decrypted: CPF } });
    pintar();
    const user = await pedirComMotivo("Emitir nota fiscal");
    await user.click(screen.getByRole("button", { name: "Ver documento" }));

    await waitFor(() => expect(screen.getByTestId("documento-revelado")).toHaveTextContent("529.982.247-25"));
    expect(post).toHaveBeenCalledWith(`/api/v1/contacts/${CONTATO}/documento`, { purpose: "Emitir nota fiscal" });
    expect(get).not.toHaveBeenCalled();
  });

  it("F1: motivo com “aspas”, travessão e 中文 é aceito e enviado inteiro (no cabeçalho o navegador recusava)", async () => {
    post.mockResolvedValue({ data: { cpf_decrypted: CPF } });
    const motivo = "Emitir “nota fiscal” — 中文";
    pintar();
    const user = await pedirComMotivo(motivo);
    expect(screen.getByRole("button", { name: "Ver documento" })).toBeEnabled();
    await user.click(screen.getByRole("button", { name: "Ver documento" }));

    await screen.findByTestId("documento-revelado");
    expect(post).toHaveBeenCalledWith(`/api/v1/contacts/${CONTATO}/documento`, { purpose: motivo });
  });

  it("B3: a tela avisa para não escrever dado pessoal no motivo", async () => {
    pintar();
    await pedirComMotivo("x");
    const dica = screen.getByText("Não escreva dados pessoais no motivo.");
    expect(screen.getByRole("textbox")).toHaveAttribute("aria-describedby", dica.id);
  });

  it("o rótulo depois de revelar é o do TIPO devolvido, e documento não-CPF sai sem máscara", async () => {
    post.mockResolvedValue({ data: { cpf_decrypted: "A12345678", document_type: "us_passport" } });
    pintar({ rotulo: "Documento", paisComCpf: false });
    const user = await pedirComMotivo("Check-in do cliente");
    await user.click(screen.getByRole("button", { name: "Ver documento" }));

    await waitFor(() => expect(screen.getByTestId("documento-revelado")).toHaveTextContent("A12345678"));
    expect(screen.queryByText("Documento")).not.toBeInTheDocument();
  });

  it("Ocultar tira o número da tela", async () => {
    post.mockResolvedValue({ data: { cpf_decrypted: CPF } });
    pintar();
    const user = await pedirComMotivo("Emitir nota fiscal");
    await user.click(screen.getByRole("button", { name: "Ver documento" }));
    await screen.findByTestId("documento-revelado");
    await user.click(screen.getByRole("button", { name: "Ocultar" }));
    expect(screen.queryByTestId("documento-revelado")).not.toBeInTheDocument();
    expect(screen.queryByText("529.982.247-25")).not.toBeInTheDocument();
  });

  it("recusa do servidor (403) é dita como recusa", async () => {
    post.mockRejectedValue(new ApiError(403, "forbidden_role", undefined, "r"));
    pintar();
    const user = await pedirComMotivo("Emitir nota fiscal");
    await user.click(screen.getByRole("button", { name: "Ver documento" }));
    expect(await screen.findByText("Você não tem permissão para ver este documento.")).toBeInTheDocument();
  });

  it("falha de rede não vira 'sem permissão'", async () => {
    post.mockRejectedValue(new Error("rede"));
    pintar();
    const user = await pedirComMotivo("Emitir nota fiscal");
    await user.click(screen.getByRole("button", { name: "Ver documento" }));
    expect(await screen.findByText("Não foi possível mostrar agora. Tente de novo.")).toBeInTheDocument();
    expect(screen.queryByText("Você não tem permissão para ver este documento.")).not.toBeInTheDocument();
  });

  it("quem não pode ver (atendente ou suporte só-leitura) não ganha o botão e a tela diz por quê", () => {
    pintar({ podeVer: false });
    expect(screen.queryByRole("button", { name: "Mostrar" })).not.toBeInTheDocument();
    expect(screen.getByText("Só gerente ou administrador vê o número.")).toBeInTheDocument();
  });
});
