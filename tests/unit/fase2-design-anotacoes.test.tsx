/**
 * Fase 2 (Atendimento e IA), visual v49 do bloco "Anotações do cliente" na
 * ficha da conversa, com o redesign LIGADO: título de seção como "CONTATO"
 * (`secao-topo`), a nota com a peça própria (13px, tons da nota interna) e,
 * sem anotação, o botão tracejado do "+ Tag". Desligado, nada muda.
 */
import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

const estado = vi.hoisted(() => ({ campos: {} as Record<string, unknown> }));

vi.mock("@/hooks/contacts/useContact", () => ({
  useContact: () => ({ data: { data: { custom_fields: estado.campos } }, isLoading: false }),
}));
vi.mock("@/hooks/contacts/useUpdateContact", () => ({
  useUpdateContact: () => ({ mutateAsync: vi.fn(), isPending: false }),
}));
vi.mock("@/lib/api/client", () => ({ apiClient: { get: vi.fn() } }));
vi.mock("@/hooks/i18n/useT", () => ({ useT: () => (texto: string) => texto }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

import { AnotacoesDoCliente } from "@/components/inbox/AnotacoesDoCliente";
import { ProvedorDoRedesign } from "@/lib/redesign/contexto";

const CONTATO = "44444444-4444-4444-8444-444444444444";

function montar(ligado: boolean, campos: Record<string, unknown>) {
  estado.campos = campos;
  return render(
    <ProvedorDoRedesign ligado={ligado}>
      <AnotacoesDoCliente contactId={CONTATO} podeEditar />
    </ProvedorDoRedesign>,
  );
}

describe("anotações do cliente — redesign ligado", () => {
  it("o título é de seção (secao-topo) e a nota leva a peça própria", () => {
    montar(true, { diag_observacoes: "Prefere de manhã" });
    const titulo = screen.getByRole("heading", { name: "Anotações do cliente" });
    expect(titulo.parentElement?.getAttribute("data-rd-chat")).toBe("secao-topo");
    expect(screen.getByTestId("anotacao-do-cliente").getAttribute("data-rd-chat")).toBe("anotacao-texto");
  });

  it("sem anotação: botão tracejado à esquerda, como o + Tag", () => {
    montar(true, {});
    const botao = screen.getByTestId("adicionar-anotacao");
    expect(botao.getAttribute("data-rd-chat")).toBe("anotacao-nova");
    expect(botao.className).toContain("border-dashed");
    expect(botao.className).not.toContain("w-full");
    expect(botao.textContent).toContain("Adicionar anotação");
  });
});

describe("anotações do cliente — redesign desligado (sem mudança)", () => {
  it("sem marcas e com o botão de largura total", () => {
    montar(false, {});
    expect(document.querySelector("[data-rd-chat]")).toBeNull();
    expect(screen.getByTestId("adicionar-anotacao").className).toContain("w-full");
  });
});
