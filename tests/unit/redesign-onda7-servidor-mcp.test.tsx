/**
 * SERVIDOR MCP EXTERNO NA ONDA 7 — igual ao protótipo v49 (ServidorMCP.dc.html): título "Servidor
 * MCP externo", faixa amarela "Só o dono da instalação configura isto.", cartão "Servidor de fora",
 * chave com botão "Mostrar" e botões na ordem Testar conexão, Salvar, Remover. Desligado, a tela de
 * sempre (DOM sem marca do redesign, Salvar antes de Testar, Remover embaixo).
 *
 * Nenhuma regra mudou: as actions são as mesmas e os data-testid também. NÃO prova a aparência.
 */
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

const redesign = vi.hoisted(() => ({ ligado: false }));

vi.mock("next/navigation", () => ({ redirect: vi.fn() }));
vi.mock("@/lib/redesign/chave", () => ({ redesignNaRequisicao: async () => redesign.ligado }));
vi.mock("@/lib/auth/server", () => ({
  requireAuth: async () => ({ id: "u1", idioma: "pt-BR", is_platform_admin: true, support: null }),
  exigirProvaDeMfa: async () => undefined,
  mfaEmDividaEstrita: () => false,
}));
vi.mock("@/app/actions/settings/definirServidorMcpExterno", () => ({ definirServidorMcpExterno: vi.fn() }));
vi.mock("@/app/actions/settings/listarFerramentasMcpExternas", () => ({ listarFerramentasMcpExternas: vi.fn() }));
vi.mock("@/lib/auth/ir-ao-desafio-de-mfa", () => ({ irAoDesafioDeMfa: vi.fn() }));

import ServidorMcpExternoPage from "@/app/app/settings/servidor-mcp-externo/page";
import { ProvedorDoRedesign } from "@/lib/redesign/contexto";

async function montar(ligado: boolean) {
  redesign.ligado = ligado;
  const ui = await ServidorMcpExternoPage();
  return render(<ProvedorDoRedesign ligado={ligado}>{ui}</ProvedorDoRedesign>);
}

afterEach(cleanup);

describe("Servidor MCP externo — onda 7", () => {
  it("desligado: a tela de sempre, sem nenhuma marca do redesign", async () => {
    const { container } = await montar(false);
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("Sistema externo da IA");
    expect(container.querySelector("[data-rd-faixa]")).toBeNull();
    expect(container.querySelector("[data-rd-ajustes]")).toBeNull();
    expect(screen.queryByText("Só o dono da instalação configura isto.")).toBeNull();
    expect(screen.queryByRole("button", { name: "Mostrar" })).toBeNull();
    const ordem = screen.getAllByRole("button").map((b) => b.getAttribute("data-testid"));
    expect(ordem).toEqual(["salvar", "testar", "remover"]);
    expect((screen.getByTestId("chave") as HTMLInputElement).type).toBe("password");
  });

  it("ligado: título, faixa amarela e cartão 'Servidor de fora' do protótipo", async () => {
    const { container } = await montar(true);
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("Servidor MCP externo");
    expect(
      screen.getByText(
        "O endereço e a chave de um sistema de fora que a IA da sua empresa pode consultar, como um sistema de pedidos ou de estoque.",
      ),
    ).toBeTruthy();
    const faixa = container.querySelector('[data-rd-ajustes="aviso-amarelo"]') as HTMLElement;
    expect(faixa.textContent).toBe("Só o dono da instalação configura isto.");
    expect(container.querySelector('[data-rd-faixa="tela"] > [data-rd-faixa="cabecalho"]')).toBeTruthy();
    expect(screen.getByText("Servidor de fora")).toBeTruthy();
    expect(screen.getByText("Tem que ser um servidor público, em https.")).toBeTruthy();
    expect(screen.getByPlaceholderText("https://mcp.seusistema.com.br/mcp")).toBeTruthy();
    expect(screen.getByPlaceholderText("Cole a chave que o sistema de fora gerou")).toBeTruthy();
  });

  it("ligado: 'Mostrar' revela e oculta a chave; ordem dos botões Testar, Salvar, Remover", async () => {
    await montar(true);
    const campo = screen.getByTestId("chave") as HTMLInputElement;
    expect(campo.type).toBe("password");
    fireEvent.click(screen.getByRole("button", { name: "Mostrar" }));
    expect(campo.type).toBe("text");
    fireEvent.click(screen.getByRole("button", { name: "Ocultar" }));
    expect(campo.type).toBe("password");
    const barra = screen.getByTestId("testar").parentElement as HTMLElement;
    expect(within(barra).getAllByRole("button").map((b) => b.getAttribute("data-testid"))).toEqual([
      "testar",
      "salvar",
      "remover",
    ]);
  });
});
