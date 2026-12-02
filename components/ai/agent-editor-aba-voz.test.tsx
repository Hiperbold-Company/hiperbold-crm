import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@/hooks/i18n/useT", () => ({ useT: () => (chave: string) => chave }));
vi.mock("@/hooks/i18n/useLocaleDeData", () => ({ useTagDeIdioma: () => "pt-BR" }));
const chave = vi.hoisted(() => ({ ligada: false }));
vi.mock("@/lib/redesign/contexto", () => ({ useRedesign: () => chave.ligada }));
vi.mock("@/hooks/ai/useAgent", () => ({
  useAgent: () => ({
    data: {
      id: "a1",
      organization_id: "o1",
      name: "Agente de voz",
      description: null,
      model: "anthropic/claude-sonnet-4-6",
      system_prompt: "x",
      is_active: true,
      is_default: false,
      config: { voice: "marin", voice_speed: 1 },
      guardrails: [],
      channel: "voice",
      active_kb_version_id: null,
      created_at: "2026-12-01T00:00:00Z",
    },
  }),
  useUpdateAgent: () => ({ isPending: false, mutateAsync: vi.fn() }),
}));

import { AgentEditor } from "./AgentEditor";

afterEach(() => {
  cleanup();
  chave.ligada = false;
});

describe("AgentEditor — aba Voz", () => {
  it("o rótulo da velocidade está ligado ao campo e a ajuda fica na mesma coluna", () => {
    render(<AgentEditor agentId="a1" />);
    const aba = screen.getByRole("tab", { name: /Voz/ });
    fireEvent.mouseDown(aba, { button: 0 });
    fireEvent.click(aba);

    const campo = screen.getByLabelText("Velocidade da fala (0,25–1,5)") as HTMLInputElement;
    expect(campo.id).toBe("voz_velocidade");
    const ajuda = screen.getByText(/1,0 é a velocidade padrão do modelo/);
    expect(campo.parentElement?.contains(ajuda)).toBe(true);
    expect(campo.closest(".grid")?.className).toContain("items-start");
  });

  it("redesign (v77/v79): título «Como ele fala» e a agenda num painel próprio", () => {
    chave.ligada = true;
    render(<AgentEditor agentId="a1" />);
    const aba = screen.getByRole("tab", { name: /Voz/ });
    fireEvent.mouseDown(aba, { button: 0 });
    fireEvent.click(aba);

    expect(screen.getByRole("heading", { name: "Como ele fala" })).toBeInTheDocument();
    const painel = document.querySelector('[data-rd-voz="painel"]');
    const agenda = document.querySelector('[data-rd-voz="painel-agenda"]');
    expect(painel).not.toBeNull();
    expect(agenda).not.toBeNull();
    expect(painel?.contains(screen.getByLabelText("Velocidade da fala (0,25–1,5)"))).toBe(true);
    expect(painel?.contains(agenda!)).toBe(false);
    expect(screen.getByText(/abaixo disso fala mais devagar, acima fala mais rápido\.$/)).toBeInTheDocument();
  });

  it("chave desligada: nenhuma marca data-rd-voz de painel nem o título novo", () => {
    render(<AgentEditor agentId="a1" />);
    const aba = screen.getByRole("tab", { name: /Voz/ });
    fireEvent.mouseDown(aba, { button: 0 });
    fireEvent.click(aba);
    expect(document.querySelector('[data-rd-voz="painel"], [data-rd-voz="painel-agenda"]')).toBeNull();
    expect(screen.queryByText("Como ele fala")).toBeNull();
  });
});
