/**
 * FASE 6 — design do documento do contato (redesign v49).
 *
 * Ficha (DocumentoDaFicha), redesign ligado:
 *   · "Cadastrado" é a etiqueta do v49 (`data-rd-documento="etiqueta"`);
 *   · "Mostrar" e "Ocultar" são ações de texto (`data-rd-documento="acao"`);
 *   · o pedido de motivo é um painel (`data-rd-documento="motivo"`) com o
 *     "Cancelar" antes do "Ver documento", como os diálogos do v49.
 * Edição (EditContactDialog), redesign ligado: com documento gravado, a etiqueta
 * "Cadastrado" aparece ao lado do rótulo, FORA dele (o rótulo segue "CPF").
 * Visual de antes: nenhuma marca nova.
 */
import { createElement, type ReactNode } from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { DocumentoDaFicha } from "@/components/contacts/DocumentoDaFicha";
import { EditContactDialog } from "@/components/contacts/EditContactDialog";
import type { Contact } from "@/lib/types/contacts";
import { ProvedorDoRedesign } from "@/lib/redesign/contexto";

vi.mock("@/hooks/auth/AuthProvider", () => ({ useActiveOrg: () => ({ country: null }) }));
vi.mock("@/hooks/i18n/useT", () => ({ useT: () => (s: string) => s }));
vi.mock("@/hooks/contacts/useUpdateContact", () => ({
  useUpdateContact: () => ({ mutateAsync: vi.fn(async () => ({})), isPending: false }),
}));
vi.mock("@/hooks/tags/useDefinirCorDaEtiqueta", () => ({
  useDefinirCorDaEtiqueta: () => ({ definirCor: vi.fn(async () => true) }),
}));
vi.mock("@/hooks/contacts/useContactTagVocabulary", () => ({
  useContactTagVocabulary: () => ({ data: [], isError: false }),
}));
vi.mock("@/lib/api/client", () => ({ apiClient: { get: vi.fn(async () => ({ data: {} })) } }));

afterEach(cleanup);

const ID = "33333333-3333-4333-8333-333333333333";

function comRedesign(no: ReactNode, ligado: boolean) {
  return render(createElement(ProvedorDoRedesign, { ligado, children: no }));
}

function ficha(ligado: boolean) {
  return comRedesign(
    createElement(DocumentoDaFicha, {
      contatoId: ID,
      temDocumento: true,
      rotulo: "CPF",
      podeVer: true,
      paisComCpf: true,
    }),
    ligado,
  );
}

const contato = {
  id: ID,
  organization_id: "22222222-2222-4222-8222-222222222222",
  name: "Ana",
  email: null,
  phone_number: null,
  birthdate: null,
  tags: [],
  custom_fields: {},
  cpf_available: true,
} as unknown as Contact;

function edicao(ligado: boolean) {
  return comRedesign(
    createElement(EditContactDialog, {
      contact: contato,
      open: true,
      onOpenChange: vi.fn(),
      customFieldDefs: [],
    }),
    ligado,
  );
}

describe("Ficha › documento — redesign ligado", () => {
  it("'Cadastrado' é etiqueta e 'Mostrar' é ação de texto", () => {
    ficha(true);
    expect(screen.getByText("Cadastrado").getAttribute("data-rd-documento")).toBe("etiqueta");
    expect(screen.getByRole("button", { name: "Mostrar" }).getAttribute("data-rd-documento")).toBe(
      "acao",
    );
  });

  it("o motivo abre num painel, com Cancelar antes de Ver documento", () => {
    const { container } = ficha(true);
    fireEvent.click(screen.getByRole("button", { name: "Mostrar" }));
    const painel = container.querySelector('[data-rd-documento="motivo"]') as HTMLElement;
    expect(painel).not.toBeNull();
    const botoes = Array.from(painel.querySelectorAll("button")).map((b) => b.textContent);
    expect(botoes).toEqual(["Cancelar", "Ver documento"]);
    expect(screen.getByLabelText(/Por que você precisa ver o documento/)).toBeTruthy();
  });
});

describe("Ficha › documento — visual de antes", () => {
  it("nenhuma marca nova", () => {
    const { container } = ficha(false);
    fireEvent.click(screen.getByRole("button", { name: "Mostrar" }));
    expect(container.querySelector("[data-rd-documento]")).toBeNull();
  });
});

describe("Editar contato › documento", () => {
  it("redesign ligado: etiqueta 'Cadastrado' ao lado do rótulo, fora dele", () => {
    edicao(true);
    const etiqueta = document.querySelector('[data-rd-documento="etiqueta"]');
    expect(etiqueta?.textContent).toBe("Cadastrado");
    expect(screen.getByLabelText("CPF")).toHaveValue("");
  });

  it("visual de antes: sem etiqueta", () => {
    edicao(false);
    expect(document.querySelector("[data-rd-documento]")).toBeNull();
  });
});
