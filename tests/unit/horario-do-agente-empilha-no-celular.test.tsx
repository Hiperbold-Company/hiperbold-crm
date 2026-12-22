/**
 * No celular, fuso, início e fim ficavam em três colunas e a hora saía cortada.
 * O jsdom não mede layout: o que se prende é a grade de uma coluna por padrão,
 * com três só quando o CARTÃO (container query) tem largura.
 */
import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import "@testing-library/jest-dom/vitest";

import {
  TriggerEditor,
  type TriggerValue,
} from "@/app/app/ai/agents/[id]/_components/TriggerEditor";

const COM_HORARIO: TriggerValue = {
  events: ["message"],
  filters: {
    ignore_groups: true,
    ignore_self: true,
    keyword_regex: null,
    business_hours: { timezone: "America/Sao_Paulo", start: "08:00", end: "18:00", weekdays: [1] },
  },
  concurrency: "one_per_conversation",
};

describe("horário de funcionamento no celular", () => {
  it("empilha em uma coluna e só abre três na caixa larga", () => {
    render(<TriggerEditor value={COM_HORARIO} onChange={() => {}} />);
    const grade = screen.getByLabelText("Fuso horário").parentElement!.parentElement!;
    const classes = grade.className.split(/\s+/);
    expect(classes).toContain("grid-cols-1");
    expect(classes).not.toContain("grid-cols-3");
    expect(classes).toContain("@min-[24rem]:grid-cols-3");
    expect(grade.closest(".\\@container")).not.toBeNull();
  });

  it("cada dia da grade vira bloco de duas linhas no celular, com campos de 44 px", () => {
    render(<TriggerEditor value={COM_HORARIO} onChange={() => {}} />);
    const campos = screen.getByLabelText("Segunda: início").parentElement!;
    const classes = campos.className.split(/\s+/);
    // Celular: os campos ocupam a linha de baixo inteira; caixa larga: lado a lado.
    expect(classes).toContain("w-full");
    expect(classes).toContain("@min-[32rem]:w-auto");
    expect(screen.getByLabelText("Segunda: início").className.split(/\s+/)).toContain("h-11");
  });
});
