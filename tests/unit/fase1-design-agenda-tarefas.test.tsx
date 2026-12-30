import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";

/**
 * Fase 1 (Agenda e tarefas), visual v49 com o redesign LIGADO:
 * - o formulário de tarefa vira o painel lateral do v49 (cabeçalho, corpo,
 *   rodapé com Cancelar/Salvar) e Prioridade/Repetir viram botões segmentados;
 * - o balão da mensagem agendada mostra a repetição como selo e "Ver envios".
 * Desligado, nada muda: Dialog central e Selects de sempre.
 */
vi.mock("@/hooks/i18n/useT", () => ({ useT: () => (texto: string) => texto }));
vi.mock("@/hooks/i18n/useLocaleDeData", () => ({ useTagDeIdioma: () => "pt-BR" }));
vi.mock("@/hooks/auth/AuthProvider", () => ({
  useUser: () => ({ id: "u-1" }),
  useRecebeAtendimento: () => true,
  usePermission: () => true,
}));
vi.mock("@/hooks/inbox/useAssignableMembers", () => ({
  useAssignableMembers: () => ({ data: [], isSuccess: true }),
}));
vi.mock("@/lib/api/client", () => ({
  apiClient: {
    get: vi.fn(async () => ({ data: [] })),
    post: vi.fn(),
    patch: vi.fn(async () => ({ data: {} })),
    delete: vi.fn(async () => ({ data: {} })),
  },
}));
vi.mock("sonner", () => ({ toast: { error: vi.fn(), success: vi.fn() } }));
vi.mock("@/components/feedback/ApiErrorToast", () => ({ showApiError: vi.fn() }));

import { FormularioDeTarefa } from "@/app/app/tasks/_components/FormularioDeTarefa";
import { BalaoAgendado } from "@/components/inbox/MensagensAgendadas";
import type { MensagemAgendada } from "@/hooks/inbox/useMensagensAgendadas";
import { ProvedorDoRedesign } from "@/lib/redesign/contexto";

function montar(ligado: boolean, ui: ReactNode) {
  return render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <ProvedorDoRedesign ligado={ligado}>{ui}</ProvedorDoRedesign>
    </QueryClientProvider>,
  );
}

describe("formulário de tarefa — redesign ligado (painel do v49)", () => {
  it("abre como painel lateral com rodapé Cancelar/Salvar", async () => {
    montar(true, <FormularioDeTarefa aberto aoMudarAbertura={vi.fn()} aoSalvar={vi.fn()} />);
    const painel = await screen.findByRole("dialog");
    expect(painel.getAttribute("data-rd-painel-lateral")).toBe("tarefa");
    const rodape = painel.querySelector('[data-rd-painel="rodape"]') as HTMLElement;
    expect(rodape).not.toBeNull();
    expect(within(rodape).getByRole("button", { name: "Cancelar" })).toBeTruthy();
    expect(within(rodape).getByRole("button", { name: "Salvar" })).toBeTruthy();
  });

  it("Prioridade é segmentada e o escolhido vai no salvar", async () => {
    const aoSalvar = vi.fn(async () => undefined);
    montar(true, <FormularioDeTarefa aberto aoMudarAbertura={vi.fn()} aoSalvar={aoSalvar} />);
    const grupo = await screen.findByRole("group", { name: "Prioridade" });
    for (const nome of ["Baixa", "Média", "Alta", "Urgente"]) {
      expect(within(grupo).getByRole("button", { name: nome })).toBeTruthy();
    }
    const alta = within(grupo).getByRole("button", { name: "Alta" });
    fireEvent.click(alta);
    expect(alta.getAttribute("aria-pressed")).toBe("true");
    expect(within(grupo).getByRole("button", { name: "Média" }).getAttribute("aria-pressed")).toBe("false");

    fireEvent.change(screen.getByLabelText("O que precisa ser feito"), { target: { value: "Ligar" } });
    fireEvent.click(screen.getByRole("button", { name: "Salvar" }));
    await waitFor(() => expect(aoSalvar).toHaveBeenCalled());
    expect((aoSalvar.mock.calls[0] as unknown as [{ priority: string }])[0].priority).toBe("high");
  });

  it("Repetir é segmentado; Semanal mostra os dias como chips", async () => {
    const aoSalvar = vi.fn(async () => undefined);
    montar(true, <FormularioDeTarefa aberto aoMudarAbertura={vi.fn()} aoSalvar={aoSalvar} />);
    const grupo = await screen.findByRole("group", { name: "Repetir" });
    for (const nome of ["Não repete", "Diária", "Semanal", "Mensal"]) {
      expect(within(grupo).getByRole("button", { name: nome })).toBeTruthy();
    }
    expect(screen.queryByRole("combobox", { name: "Repetir" })).toBeNull();
    fireEvent.click(within(grupo).getByRole("button", { name: "Semanal" }));
    const dias = await screen.findByRole("group", { name: "Dias da semana" });
    const seg = within(dias).getByRole("button", { name: "Seg" });
    fireEvent.click(seg);
    expect(seg.getAttribute("aria-pressed")).toBe("true");

    fireEvent.change(screen.getByLabelText("O que precisa ser feito"), { target: { value: "Rotina" } });
    fireEvent.click(screen.getByRole("button", { name: "Salvar" }));
    await waitFor(() => expect(aoSalvar).toHaveBeenCalled());
    const enviado = (aoSalvar.mock.calls[0] as unknown as [{ recurrence: { tipo: string; dias: number[] } }])[0];
    expect(enviado.recurrence.tipo).toBe("semanal");
    expect(enviado.recurrence.dias).toContain(1);
  });
});

describe("formulário de tarefa — redesign desligado (sem mudança)", () => {
  it("segue no Dialog central com Selects", async () => {
    montar(false, <FormularioDeTarefa aberto aoMudarAbertura={vi.fn()} aoSalvar={vi.fn()} />);
    const dialogo = await screen.findByRole("dialog");
    expect(dialogo.getAttribute("data-rd-painel-lateral")).toBeNull();
    expect(dialogo.querySelector('[data-rd-painel="rodape"]')).toBeNull();
    expect(screen.queryByRole("group", { name: "Prioridade" })).toBeNull();
    expect(screen.getByRole("combobox", { name: "Repetir" })).toBeTruthy();
    expect(screen.getByRole("combobox", { name: "Prioridade" })).toBeTruthy();
  });
});

const serie = (extra: Partial<MensagemAgendada> = {}): MensagemAgendada =>
  ({
    id: "s1",
    conversation_id: "c1",
    created_by: "u1",
    body: "Lembrete da consulta",
    template: null,
    send_at: "2026-12-08T12:00:00.000Z",
    status: "agendada",
    motivo: null,
    message_id: null,
    adiada_ate: null,
    updated_at: "2026-12-01T10:00:00.000Z",
    recorrencia: "semanal",
    intervalo_dias: null,
    termino_local: null,
    ...extra,
  }) as unknown as MensagemAgendada;

describe("balão da mensagem agendada — redesign ligado", () => {
  it("mostra a repetição como selo e o link Ver envios", async () => {
    montar(true, <BalaoAgendado agendada={serie()} fuso="America/Sao_Paulo" podeMudar />);
    const balao = await screen.findByTestId("balao-agendado");
    const selo = within(balao).getByTestId("selo-da-repeticao");
    expect(selo.textContent).toContain("Toda semana");
    expect(within(balao).getByRole("button", { name: "Ver envios" })).toBeTruthy();
  });

  it("desligado: sem selo novo", async () => {
    montar(false, <BalaoAgendado agendada={serie()} fuso="America/Sao_Paulo" podeMudar />);
    const balao = await screen.findByTestId("balao-agendado");
    expect(within(balao).queryByTestId("selo-da-repeticao")).toBeNull();
  });
});
