/**
 * FASE 16 NO V2 — a regra «Tarefa criada neste fluxo» no formulário da condição: marcas
 * `tarefa`, `tarefa-item-apoio` («Passo N» embaixo de cada item da lista), `tarefa-vazia`,
 * `tarefa-solta` e `tarefa-ajuda` (com a regra do oficial: cancelada = não; apagada = falso).
 * Desligado, nenhuma marca e o mesmo conteúdo. O bloco "redesign: fase 16" fica antes da onda 5.
 * NÃO prova a aparência: jsdom não pinta.
 */
import fs from "node:fs";
import path from "node:path";

import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/api/client", () => ({ apiClient: { get: vi.fn().mockResolvedValue({ data: [] }) } }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn(), warning: vi.fn() } }));
vi.mock("@/hooks/i18n/useT", () => ({ useT: () => (s: string) => s }));

import { ConditionForm } from "@/components/fluxos/editor/forms/ConditionForm";
import type { TarefaAnterior } from "@/lib/followup/tarefas-anteriores";
import { ProvedorDoRedesign } from "@/lib/redesign/contexto";

beforeAll(() => {
  Element.prototype.hasPointerCapture ??= () => false;
  Element.prototype.setPointerCapture ??= () => {};
  Element.prototype.releasePointerCapture ??= () => {};
  Element.prototype.scrollIntoView ??= () => {};
});
afterEach(cleanup);

const LIGAR: TarefaAnterior = { id: "task-1", titulo: "Ligar para o cliente", passo: 2 };
const SEM_TITULO: TarefaAnterior = { id: "task-2", titulo: "", passo: 3 };

function montar(ligado: boolean, key: string, tarefas: TarefaAnterior[]) {
  return render(
    <ProvedorDoRedesign ligado={ligado}>
      <ConditionForm
        config={{ combinator: "and", checks: [{ field: "task_status", op: "eq", value: "sim", key }] } as never}
        onChange={vi.fn()}
        tarefasAnteriores={tarefas}
      />
    </ProvedorDoRedesign>,
  );
}

const AJUDA = "Sim: já concluída. Não: ainda aberta ou cancelada. Se a tarefa for apagada, a condição dá falso.";

describe("fase 16 no v2 — tarefa do fluxo", () => {
  it("ligado: seletor marcado, «Passo N» só nos itens com título, e as duas ajudas", async () => {
    const { container } = montar(true, "task-1", [LIGAR, SEM_TITULO]);
    expect(container.querySelector('[data-rd-editor="tarefa"]')).not.toBeNull();
    expect(screen.getByText(AJUDA).getAttribute("data-rd-editor")).toBe("tarefa-ajuda");
    expect(container.querySelectorAll('[data-rd-editor="tarefa-ajuda"]')).toHaveLength(2);

    await userEvent.setup().click(screen.getByLabelText("Tarefa do fluxo"));
    // o nome da opção segue sendo o título (o «Passo N» é aria-hidden)
    const ligar = await screen.findByRole("option", { name: "Ligar para o cliente" });
    const apoio = ligar.querySelector('[data-rd-editor="tarefa-item-apoio"]');
    expect(apoio?.textContent).toBe("Passo 2");
    expect(apoio?.getAttribute("aria-hidden")).toBe("true");
    const semTitulo = screen.getByRole("option", { name: "Tarefa sem título (passo 3)" });
    expect(semTitulo.querySelector('[data-rd-editor="tarefa-item-apoio"]')).toBeNull();
  });

  it("ligado: sem tarefa antes vira a caixa `tarefa-vazia`; tarefa que saiu vira `tarefa-solta`", () => {
    const vazio = montar(true, "", []);
    expect(vazio.getByTestId("regra-sem-tarefa-no-fluxo").getAttribute("data-rd-editor")).toBe("tarefa-vazia");
    cleanup();
    const solta = montar(true, "task-9", [LIGAR]);
    expect(solta.getByTestId("regra-tarefa-solta").getAttribute("data-rd-editor")).toBe("tarefa-solta");
  });

  it("desligado: mesmo conteúdo, nenhuma marca", () => {
    const { container } = montar(false, "task-1", [LIGAR]);
    expect(screen.getByText(AJUDA)).toBeTruthy();
    expect(container.querySelector("[data-rd-editor]")).toBeNull();
  });

  it("o bloco CSS fica antes da onda 5 e só pinta sob a chave ligada", () => {
    const css = fs.readFileSync(path.join(process.cwd(), "app/globals.css"), "utf8");
    const ini = css.indexOf("/* redesign: fase 16 ───");
    const fim = css.indexOf("/* redesign: fase 16 — fim");
    expect(ini).toBeGreaterThan(-1);
    expect(fim).toBeGreaterThan(ini);
    expect(fim).toBeLessThan(css.indexOf("/* redesign: onda5 plataforma ───"));
    const regras = css.slice(ini, fim).split("\n").filter((l) => /\{\s*$/.test(l) && !l.trim().startsWith("@media"));
    expect(regras.length).toBeGreaterThan(0);
    for (const r of regras) expect(r.trim().startsWith('[data-redesign="ligado"]')).toBe(true);
  });
});
