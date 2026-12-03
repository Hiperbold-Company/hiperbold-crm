/**
 * A REGRA «TAREFA CRIADA NESTE FLUXO» NO PAINEL DA CONDIÇÃO (#5345/#5401, porte do oficial).
 *
 * Campo novo do seletor «Campo»: o seletor de operador vira «foi concluída» /
 * «não foi concluída» e o valor vira o seletor do passo «criar tarefa». O que
 * vai ao `onChange` é o que o motor lê: `op: "eq"`, `value: "sim" | "nao"`,
 * `key` = id do nó.
 *
 * ⚠️ NÃO é a prova do DoD 12: jsdom não tem layout.
 */
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeAll, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/api/client", () => ({ apiClient: { get: vi.fn().mockResolvedValue({ data: [] }) } }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn(), warning: vi.fn() } }));
vi.mock("@/hooks/i18n/useT", () => ({ useT: () => (s: string) => s }));
vi.mock("@/hooks/followup/useEtapasDoFluxo", () => ({
  useEtapasDoFluxo: () => ({ etapas: [], carregando: false, falhou: false, nomes: {} }),
  etapasPorFunil: () => [],
}));

import type { TarefaAnterior } from "@/lib/followup/tarefas-anteriores";
import { ConditionForm } from "./ConditionForm";

beforeAll(() => {
  Element.prototype.hasPointerCapture ??= () => false;
  Element.prototype.setPointerCapture ??= () => {};
  Element.prototype.releasePointerCapture ??= () => {};
  Element.prototype.scrollIntoView ??= () => {};
});

type Check = { field: string; op: string; value: string | number; key?: string };

const LIGAR: TarefaAnterior = { id: "task-1", titulo: "Ligar para o cliente", passo: 1 };
const SEM_TITULO: TarefaAnterior = { id: "task-2", titulo: "", passo: 3 };

function montar(checks: Check[], tarefasAnteriores: TarefaAnterior[] = [LIGAR]) {
  const onChange = vi.fn();
  render(
    <ConditionForm
      config={{ combinator: "and", checks } as never}
      onChange={onChange}
      tarefasAnteriores={tarefasAnteriores}
    />,
  );
  return { onChange };
}

function ultimaRegra(onChange: ReturnType<typeof vi.fn>): Check {
  expect(onChange).toHaveBeenCalled();
  return (onChange.mock.calls.at(-1)![0] as { checks: Check[] }).checks[0]!;
}

describe("a regra «Tarefa criada neste fluxo» se escolhe, não se digita", () => {
  it("trocar o campo para a tarefa e escolher o passo e «não foi concluída» grava key, op e valor", async () => {
    const user = userEvent.setup();
    const { onChange } = montar([{ field: "lead_date", op: "passou_ha", value: 0, key: "fim_teste" }]);

    await user.click(screen.getByLabelText("Campo"));
    await user.click(await screen.findByRole("option", { name: "Tarefa criada neste fluxo" }));
    // A chave da regra de data não sobrevive: `fim_teste` não é nó do grafo.
    expect(ultimaRegra(onChange).key).toBeUndefined();
    expect(ultimaRegra(onChange)).toMatchObject({ field: "task_status", op: "eq", value: "" });

    await user.click(screen.getByLabelText("Tarefa do fluxo"));
    await user.click(await screen.findByRole("option", { name: "Ligar para o cliente" }));
    await user.click(screen.getByLabelText("Operador"));
    await user.click(await screen.findByRole("option", { name: "não foi concluída" }));

    expect(ultimaRegra(onChange)).toMatchObject({ field: "task_status", op: "eq", key: "task-1", value: "nao" });
  });

  it("reaberta, a regra mostra o passo e a resposta que estavam gravados", () => {
    montar([{ field: "task_status", op: "eq", value: "sim", key: "task-1" }]);

    expect(screen.getByLabelText("Tarefa do fluxo")).toHaveTextContent("Ligar para o cliente");
    expect(screen.getByLabelText("Operador")).toHaveTextContent("foi concluída");
  });

  it("passo sem título aparece como «Tarefa sem título (passo N)»", async () => {
    const user = userEvent.setup();
    montar([{ field: "task_status", op: "eq", value: "sim", key: "" }], [LIGAR, SEM_TITULO]);

    await user.click(screen.getByLabelText("Tarefa do fluxo"));
    expect(await screen.findByRole("option", { name: "Tarefa sem título (passo 3)" })).toBeInTheDocument();
  });

  it("sem passo «Criar tarefa» antes, a tela diz o que fazer no lugar do seletor", () => {
    montar([{ field: "task_status", op: "eq", value: "", key: "" }], []);

    expect(screen.getByTestId("regra-sem-tarefa-no-fluxo")).toBeInTheDocument();
    expect(screen.queryByLabelText("Tarefa do fluxo")).toBeNull();
  });

  it("o passo gravado que saiu do fluxo (ou foi para depois) vira «(tarefa removida)» inválido", () => {
    montar([{ field: "task_status", op: "eq", value: "sim", key: "apagado" }]);

    const seletor = screen.getByLabelText("Tarefa do fluxo");
    expect(seletor).toHaveTextContent("(tarefa removida)");
    expect(seletor).toHaveAttribute("aria-invalid", "true");
    expect(screen.getByTestId("regra-tarefa-solta")).toBeInTheDocument();
  });
});
