// @vitest-environment jsdom
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ aplicar: vi.fn(), dispensar: vi.fn(), push: vi.fn(), sucesso: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: h.push, refresh: vi.fn() }) }));
vi.mock("sonner", () => ({ toast: { success: h.sucesso, error: vi.fn() } }));
vi.mock("@/app/actions/onboarding/respostasProntas", () => ({
  aplicarRespostasProntas: h.aplicar,
  dispensarRespostasProntas: h.dispensar,
}));

import { respostasDoTipo } from "@/lib/onboarding/respostas-prontas";
import { RespostasClient } from "./_client";

const modelo = respostasDoTipo("clinica", "pt-BR");
const total = modelo.length;

beforeEach(() => {
  vi.clearAllMocks();
  h.dispensar.mockResolvedValue({ ok: true });
});

describe("tela das respostas prontas", () => {
  it("vem tudo marcado; desmarcar e editar mudam o que é enviado", async () => {
    h.aplicar.mockResolvedValue({ ok: true, criadas: total - 1, semAtalho: 2 });
    render(<RespostasClient tipoInicial="clinica" idioma="pt-BR" />);
    expect(screen.getByText(`${total} de ${total} escolhidas`)).toBeTruthy();

    fireEvent.click(screen.getAllByRole("checkbox")[1]!);
    fireEvent.click(screen.getAllByRole("button", { name: "Editar" })[0]!);
    fireEvent.change(screen.getByLabelText("Texto"), { target: { value: "Oi, tudo bem?" } });
    fireEvent.click(screen.getByRole("button", { name: "Usar estas respostas" }));

    await waitFor(() => expect(h.push).toHaveBeenCalledWith("/onboarding/done"));
    const enviado = h.aplicar.mock.calls[0]![0] as Array<{ titulo: string; texto: string }>;
    expect(enviado).toHaveLength(total - 1);
    expect(enviado[0]!.texto).toBe("Oi, tudo bem?");
    expect(enviado.some((e) => e.titulo === modelo[1]!.titulo)).toBe(false);
    expect(h.sucesso.mock.calls[0]![0]).toBe(
      `${total - 1} respostas rápidas criadas. 2 ficaram sem atalho porque ele já existia.`,
    );
  });

  it("falhou: mostra o erro, não sai da tela e mantém a escolha", async () => {
    h.aplicar.mockResolvedValue({ ok: false, error: "write_failed" });
    render(<RespostasClient tipoInicial="clinica" idioma="pt-BR" />);
    fireEvent.click(screen.getByRole("button", { name: "Usar estas respostas" }));
    expect((await screen.findByRole("alert")).textContent).toContain("Não foi possível criar as respostas");
    expect(h.push).not.toHaveBeenCalled();
  });

  it("nenhuma marcada: não dá para aplicar, mas dá para sair", async () => {
    render(<RespostasClient tipoInicial="clinica" idioma="pt-BR" />);
    for (const c of screen.getAllByRole("checkbox")) fireEvent.click(c);
    expect((screen.getByRole("button", { name: "Usar estas respostas" }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Agora não" }));
    await waitFor(() => expect(h.push).toHaveBeenCalledWith("/onboarding/done"));
    expect(h.dispensar).toHaveBeenCalled();
  });
});
