/**
 * A janela do Ganho só convida a registrar venda com "Registrar venda" ligada na empresa.
 */
import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { GanharComVendasDialog } from "@/components/kanban/GanharComVendasDialog";
import type { Lead } from "@/lib/types/leads";

const sessao = vi.hoisted(() => ({ org: {} as Record<string, unknown> }));
vi.mock("@/hooks/auth/AuthProvider", () => ({ useActiveOrg: () => sessao.org }));

const LEAD = {
  id: "l-1", title: "Plano", status: "open", currency: "BRL",
  value_cents: 70_000, valor_pelas_vendas: true, valor_digitado_cents: 50_000,
} as unknown as Lead;

const janela = () => {
  render(<GanharComVendasDialog leads={[LEAD]} onOpenChange={() => {}} onConfirm={() => {}} />);
  return screen.getByTestId("ganhar-com-vendas").textContent;
};

describe("aviso do Ganho com vendas", () => {
  it("ligada: convida a registrar o que faltou", () => {
    sessao.org = { registrar_venda: true };
    expect(janela()).toContain("Se faltou alguma, registre antes.");
  });

  it("desligada: só diz o que conta", () => {
    sessao.org = { registrar_venda: false };
    const texto = janela();
    expect(texto).toContain("Na meta e nos relatórios contam as vendas registradas.");
    expect(texto).not.toContain("registre antes");
  });
});
