/**
 * O painel "Personalizar colunas" no modo EXPORTAR ("Escolher colunas para exportar"): roda o
 * componente de verdade. Só a gravação das colunas da TELA (`useColunasDeContatos`, que fala com a
 * rede e não entra no modo exportar) e a tradução são dublês.
 */
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { MAXIMO_DE_COLUNAS } from "@/lib/contacts/colunas-da-lista";
import { COLUNAS_DA_EXPORTACAO } from "@/lib/contacts/colunas-da-exportacao";
import { PersonalizarColunasDialog, type ModoExportar } from "./PersonalizarColunasDialog";

vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock("@/hooks/i18n/useT", () => ({ useT: () => (s: string) => s }));
const salvarTela = vi.fn();
vi.mock("@/hooks/contacts/useColunasDeContatos", () => ({
  useColunasDeContatos: () => ({
    colunas: ["nome", "email", "acoes"],
    padrao: false,
    carregando: false,
    salvar: { mutateAsync: salvarTela, isPending: false },
    restaurar: { mutateAsync: vi.fn(), isPending: false },
  }),
}));

const CAMPOS = Array.from({ length: 10 }, (_, i) => ({ key: `campo${i}`, label: `Campo ${i}` }));

function abrir(parcial: Partial<ModoExportar> = {}) {
  const onExportar = vi.fn();
  render(
    <PersonalizarColunasDialog
      open
      onOpenChange={() => undefined}
      camposDoContato={[...CAMPOS, { key: "cargo", label: "Cargo / Posição" }]}
      exportar={{
        colunasIniciais: ["nome", "utm_source", "cf:cargo"],
        comCpf: false,
        exportando: false,
        onExportar,
        ...parcial,
      }}
    />,
  );
  return { onExportar };
}

const escolhidas = () =>
  [...document.querySelectorAll("[data-colunas-escolhidas] [data-coluna]")].map((li) => li.getAttribute("data-coluna"));

describe("Escolher colunas para exportar", () => {
  it("abre com o título do modo e a pré-seleção recebida, na ordem", () => {
    abrir();
    expect(screen.getByText("Escolher colunas para exportar")).toBeTruthy();
    expect(screen.queryByText("Personalizar colunas")).toBeNull();
    expect(escolhidas()).toEqual(["nome", "utm_source", "cf:cargo"]);
    // Nada é "fixa" no arquivo.
    expect(screen.queryByText("fixa")).toBeNull();
  });

  it(`sem o limite de ${MAXIMO_DE_COLUNAS}: marcar todas leva TODAS as colunas e nenhuma caixa trava`, async () => {
    const user = userEvent.setup();
    const { onExportar } = abrir();
    await user.click(screen.getByRole("button", { name: "Marcar todas" }));
    // Sistema (sem CPF: este usuário não o vê) + 11 campos do contato.
    const total = COLUNAS_DA_EXPORTACAO.length - 1 + CAMPOS.length + 1;
    expect(escolhidas()).toHaveLength(total);
    expect(total).toBeGreaterThan(MAXIMO_DE_COLUNAS);
    for (const caixa of screen.getAllByRole("checkbox")) expect((caixa as HTMLInputElement).disabled).toBe(false);
    expect(screen.queryByText("Limite de colunas atingido. Desmarque uma para escolher outra.")).toBeNull();

    await user.click(screen.getByRole("button", { name: "Exportar CSV" }));
    const enviadas = onExportar.mock.calls[0]![0] as string[];
    expect(enviadas).toHaveLength(total);
    // A pré-seleção continua na frente, na ordem; o resto vem depois.
    expect(enviadas.slice(0, 3)).toEqual(["nome", "utm_source", "cf:cargo"]);
    expect(salvarTela).not.toHaveBeenCalled();
  });

  it("CPF só é oferecido a quem o vê", () => {
    abrir({ comCpf: false });
    expect(screen.queryByText("CPF / documento")).toBeNull();
  });

  it("com CPF permitido, a coluna aparece desmarcada (nunca pré-selecionada por conta própria)", () => {
    abrir({ comCpf: true });
    const rotulo = screen.getByText("CPF / documento").closest("label")!;
    expect((within(rotulo).getByRole("checkbox") as HTMLInputElement).checked).toBe(false);
  });

  it("a ordem muda pelas setas (a primeira também sobe/desce) e desmarcar tira do arquivo", async () => {
    const user = userEvent.setup();
    const { onExportar } = abrir();
    await user.click(screen.getByRole("button", { name: "Descer Nome" }));
    expect(escolhidas()).toEqual(["utm_source", "nome", "cf:cargo"]);
    await user.click(screen.getByText("UTM origem (utm_source)", { selector: "label span" }));
    expect(escolhidas()).toEqual(["nome", "cf:cargo"]);
    await user.click(screen.getByRole("button", { name: "Exportar CSV" }));
    expect(onExportar).toHaveBeenCalledWith(["nome", "cf:cargo"]);
  });

  it("sem coluna nenhuma, não exporta", async () => {
    abrir({ colunasIniciais: [] });
    expect((screen.getByRole("button", { name: "Exportar CSV" }) as HTMLButtonElement).disabled).toBe(true);
  });
});
