/**
 * O DOCUMENTO NA EDIÇÃO DO CONTATO (porte do upstream #4865, com o tipo do fork).
 *
 * O PATCH já aceitava `cpf`, mas o "Editar contato" não tinha o campo. Agora:
 * o campo nasce VAZIO (o número gravado nunca vem para a tela), vazio mantém o
 * gravado (nada de `cpf` no payload), preenchido troca, e a régua é a do
 * cadastro — documento inválido não sai.
 *
 * CPF fictício (gerado pelo dígito verificador), nunca de pessoa real.
 */
import { useState } from "react";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { EditContactDialog } from "@/components/contacts/EditContactDialog";
import type { Contact } from "@/lib/types/contacts";

const { pais } = vi.hoisted(() => ({ pais: { country: null as string | null } }));
vi.mock("@/hooks/auth/AuthProvider", () => ({ useActiveOrg: () => pais }));
vi.mock("@/hooks/i18n/useT", () => ({ useT: () => (s: string) => s }));
vi.mock("@/hooks/contacts/useUpdateContact", () => ({ useUpdateContact: () => useUpdate }));
vi.mock("@/hooks/tags/useDefinirCorDaEtiqueta", () => ({
  useDefinirCorDaEtiqueta: () => ({ definirCor: vi.fn(async () => true) }),
}));
vi.mock("@/hooks/contacts/useContactTagVocabulary", () => ({
  useContactTagVocabulary: () => ({ data: [], isError: false }),
}));
const { mutateAsync, useUpdate } = vi.hoisted(() => ({
  mutateAsync: vi.fn(),
  useUpdate: { mutateAsync: vi.fn(), isPending: false },
}));

const contato = {
  id: "33333333-3333-4333-8333-333333333333",
  organization_id: "22222222-2222-4222-8222-222222222222",
  name: "Ana",
  email: null,
  phone_number: null,
  birthdate: null,
  tags: [],
  custom_fields: {},
  cpf_available: true,
} as unknown as Contact;

function pintar() {
  function Janela() {
    const [aberto, setAberto] = useState(true);
    return <EditContactDialog contact={contato} open={aberto} onOpenChange={setAberto} customFieldDefs={[]} />;
  }
  render(<Janela />);
}

beforeEach(() => {
  vi.clearAllMocks();
  pais.country = null;
  useUpdate.mutateAsync = mutateAsync;
  mutateAsync.mockResolvedValue({});
});

describe("Editar contato › documento", () => {
  it("o campo nasce vazio e diz que já há documento", () => {
    pintar();
    expect(screen.getByLabelText("CPF")).toHaveValue("");
    expect(
      screen.getByText("Já há um documento cadastrado. Deixe vazio para manter; preencha para trocar."),
    ).toBeInTheDocument();
  });

  it("vazio mantém o gravado: o PATCH sai sem `cpf`", async () => {
    pintar();
    await userEvent.setup().click(screen.getByRole("button", { name: "Salvar" }));
    expect(mutateAsync).toHaveBeenCalledTimes(1);
    expect(mutateAsync.mock.calls[0]![0]).not.toHaveProperty("cpf");
  });

  it("preenchido troca: o PATCH leva o CPF digitado", async () => {
    pintar();
    const user = userEvent.setup();
    await user.type(screen.getByLabelText("CPF"), "529.982.247-25");
    await user.click(screen.getByRole("button", { name: "Salvar" }));
    expect(mutateAsync).toHaveBeenCalledTimes(1);
    expect(mutateAsync.mock.calls[0]![0]).toMatchObject({ cpf: "529.982.247-25" });
  });

  it("CPF inválido não sai, e o erro nasce no campo", async () => {
    pintar();
    const user = userEvent.setup();
    await user.type(screen.getByLabelText("CPF"), "111.111.111-11");
    await user.click(screen.getByRole("button", { name: "Salvar" }));
    expect(mutateAsync).not.toHaveBeenCalled();
    expect(screen.getByRole("alert")).toBeInTheDocument();
  });

  it("nos EUA há o seletor de tipo, e o tipo vai junto com o número", async () => {
    pais.country = "US";
    pintar();
    const user = userEvent.setup();
    await user.selectOptions(screen.getByLabelText("Tipo de documento"), "us_passport");
    await user.type(screen.getByLabelText("Número do documento"), "A12345678");
    await user.click(screen.getByRole("button", { name: "Salvar" }));
    expect(mutateAsync).toHaveBeenCalledTimes(1);
    expect(mutateAsync.mock.calls[0]![0]).toMatchObject({ cpf: "A12345678", document_type: "us_passport" });
  });
});
