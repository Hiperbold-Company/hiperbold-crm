/**
 * O CARD DO NEGÓCIO MOSTRA E EDITA O CARGO DO CONTATO quando o funil declara o campo como do contato.
 *
 * Caso real (CBEXS, 18/12/2026): cargo é dado da pessoa. Com `escopo: "contato"`, a seção "Contato"
 * do dossiê mostra o cargo da FICHA DO CONTATO — e não recua para um valor antigo esquecido no
 * negócio, que a edição do contato não alcançaria — e oferece "Editar contato", que abre o MESMO
 * diálogo da ficha com os campos de escopo contato (o cargo aparece uma vez, não duas).
 *
 * O diálogo entra como dublê que só registra os campos que recebeu: o que se prova aqui é a fiação
 * (quais definições o card entrega), não o formulário, que tem testes próprios.
 *
 * Sabotagem conferida (18/12/2026): sem o terceiro argumento de `cargoEEmpresa` no card, o caso
 * "não recua para o negócio" fica vermelho; trocar `"contato"` por `"negocio"` no `camposPorEscopo`
 * do card deixa vermelho o caso do diálogo; ignorar `podeEditarContato` deixa vermelho o "sem
 * permissão". A régua do papel (`agent`+, fora do suporte só-leitura) é calculada no
 * `LeadDossier`, que já resolve papel e suporte, e entra aqui pela prop.
 */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { cargoEEmpresa } from "@/lib/contacts/cargo-e-empresa";

const useContact = vi.hoisted(() => vi.fn());
const useDefaultPipeline = vi.hoisted(() => vi.fn());
const dialogo = vi.hoisted(() => ({ chaves: null as string[] | null }));

vi.mock("@/hooks/i18n/useT", () => ({ useT: () => (texto: string) => texto }));
vi.mock("@/hooks/contacts/useContact", () => ({ useContact }));
vi.mock("@/hooks/pipelines/useDefaultPipeline", () => ({ useDefaultPipeline }));
vi.mock("@/hooks/contacts/useContactList", () => ({ useContactList: () => ({ data: null, isLoading: false }) }));
vi.mock("@/hooks/leads/useContatosRelacionados", () => ({
  useContatosRelacionados: () => ({ data: { data: [] }, isLoading: false, isError: false }),
  chaveDosContatosRelacionados: (id: string) => ["relacionados", id],
}));
vi.mock("@/hooks/leads/useParticipantesDoNegocio", () => ({
  useAdicionarParticipante: () => ({ mutateAsync: vi.fn(), isPending: false }),
  useAdicionarPeloTelefone: () => ({ mutateAsync: vi.fn(), isPending: false }),
  useRemoverParticipante: () => ({ mutate: vi.fn(), isPending: false }),
}));
vi.mock("@/hooks/contacts/useUpdateContact", () => ({
  useUpdateContact: () => ({ mutateAsync: vi.fn(), isPending: false }),
}));
vi.mock("@/hooks/kanban/useBoard", () => ({ chaveDoQuadro: (id: string | null) => ["kanban-board", id] }));
vi.mock("@/components/contacts/EditContactDialog", () => ({
  EditContactDialog: ({ customFieldDefs }: { customFieldDefs?: Array<{ key: string }> }) => {
    dialogo.chaves = (customFieldDefs ?? []).map((c) => c.key);
    return <div data-testid="dialogo-do-contato" />;
  },
}));
vi.mock("sonner", () => ({ toast: { error: vi.fn(), success: vi.fn() } }));
vi.mock("next/link", () => ({
  default: ({ href, children }: { href: string; children: ReactNode }) => <a href={href}>{children}</a>,
}));

import { ContatoDoNegocio } from "@/components/kanban/ContatoDoNegocio";

const CAMPOS = [
  { key: "empresa", label: "Empresa", type: "text" },
  { key: "cargo", label: "Cargo / Posição", type: "text", escopo: "contato" },
  { key: "setor", label: "Setor", type: "text", escopo: "contato" },
];

function contato(custom_fields: Record<string, unknown>) {
  return {
    id: "c-1",
    name: "Ana Souza",
    display_name: null,
    email: "ana@exemplo.com",
    phone_number: "+5511999998888",
    updated_at: "2026-12-18T10:00:00Z",
    is_anonymized: false,
    custom_fields,
  };
}

function montar(camposDoNegocio: Record<string, unknown>, podeEditarContato = true) {
  return render(
    <QueryClientProvider client={new QueryClient()}>
      <ContatoDoNegocio
        contactId="c-1"
        pipelineId="p-1"
        camposDoNegocio={camposDoNegocio}
        podeEditarContato={podeEditarContato}
      />
    </QueryClientProvider>,
  );
}

/** O valor da linha "Cargo" do bloco de dados do contato. */
function linhaDoCargo(): string | null {
  const dt = screen.getByText("Cargo");
  return dt.nextElementSibling?.textContent ?? null;
}

beforeEach(() => {
  vi.clearAllMocks();
  dialogo.chaves = null;
  useDefaultPipeline.mockReturnValue({ data: { pipeline: { settings: { fields: CAMPOS } }, stages: [] } });
});

afterEach(cleanup);

describe("cargoEEmpresa com campos de escopo contato", () => {
  it("campo do contato não recua para o negócio; campo do negócio continua recuando", () => {
    const doNegocio = { cargo: "Antigo no card", empresa: "Do card" };
    expect(cargoEEmpresa({}, doNegocio, new Set(["cargo"]))).toEqual({ cargo: null, empresa: "Do card" });
    expect(cargoEEmpresa({}, doNegocio)).toEqual({ cargo: "Antigo no card", empresa: "Do card" });
    expect(cargoEEmpresa({ cargo: "Diretora" }, doNegocio, new Set(["cargo"])).cargo).toBe("Diretora");
  });
});

describe("ContatoDoNegocio: cargo de escopo contato", () => {
  it("⭐ mostra o cargo da FICHA DO CONTATO, não o que ficou no negócio", () => {
    useContact.mockReturnValue({
      data: { data: contato({ cargo: "Diretora" }) },
      isLoading: false,
      isError: false,
    });
    montar({ cargo: "Antigo no card" });
    expect(linhaDoCargo()).toBe("Diretora");
    expect(screen.queryByText("Antigo no card")).toBeNull();
  });

  it("contato sem cargo e campo de escopo contato: não recua para o negócio", () => {
    useContact.mockReturnValue({ data: { data: contato({}) }, isLoading: false, isError: false });
    montar({ cargo: "Antigo no card" });
    expect(linhaDoCargo()).toBe("—");
  });

  it("'Editar contato' abre o diálogo do contato com os campos de escopo contato — o cargo uma vez", () => {
    useContact.mockReturnValue({ data: { data: contato({ cargo: "Diretora" }) }, isLoading: false, isError: false });
    montar({});
    expect(screen.queryByTestId("dialogo-do-contato")).toBeNull();
    fireEvent.click(screen.getByTestId("editar-contato-do-negocio"));
    expect(screen.getByTestId("dialogo-do-contato")).toBeTruthy();
    expect(dialogo.chaves).toEqual(["cargo", "setor"]);
    expect(screen.getAllByText("Cargo")).toHaveLength(1);
  });

  it("sem permissão (papel abaixo de agent ou suporte só-leitura): sem botão de editar", () => {
    useContact.mockReturnValue({ data: { data: contato({ cargo: "Diretora" }) }, isLoading: false, isError: false });
    montar({}, false);
    expect(screen.queryByTestId("editar-contato-do-negocio")).toBeNull();
    expect(linhaDoCargo()).toBe("Diretora");
  });

  it("contato anonimizado: sem botão de editar", () => {
    useContact.mockReturnValue({
      data: { data: { ...contato({}), is_anonymized: true } },
      isLoading: false,
      isError: false,
    });
    montar({});
    expect(screen.queryByTestId("editar-contato-do-negocio")).toBeNull();
  });
});
