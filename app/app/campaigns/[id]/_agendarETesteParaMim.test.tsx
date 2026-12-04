/**
 * Os dois botões novos do detalhe da campanha (parte B):
 *  - "Agendar": data e horário no fuso da empresa, com a régua do assistente
 *    (data de hoje em diante; hoje, só com 15 min de antecedência); sai o
 *    instante UTC para a ação `agendar`;
 *  - "Enviar um teste para mim": enviando → "Teste enviado para (11) 9••••-1234."
 *    (role=status, some em 6 s) ou o erro por código (role=alert); o link para
 *    IA › Avisos só aparece para admin.
 */
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { DialogoAgendarCampanha, textoDoAgendamento } from "./_agendarCampanha";
import { BotaoTesteParaMim, DURACAO_DO_AVISO_MS } from "./_testeParaMim";

vi.mock("@/hooks/i18n/useT", () => ({ useT: () => (chave: string) => chave }));

const FUSO = "America/Sao_Paulo";

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("Agendar", () => {
  function abrir() {
    const onAgendar = vi.fn();
    render(<DialogoAgendarCampanha fuso={FUSO} enviando={false} onAgendar={onAgendar} onFechar={vi.fn()} />);
    return onAgendar;
  }

  it("data e horário no futuro: manda o instante UTC do horário de Brasília", () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-04T12:00:00Z")); // 09:00 em Brasília
    const onAgendar = abrir();
    expect(screen.getByLabelText("Data").getAttribute("min")).toBe("2026-12-04");
    expect(screen.getByLabelText("Horário").getAttribute("step")).toBe("900");
    fireEvent.change(screen.getByLabelText("Data"), { target: { value: "2026-12-05" } });
    fireEvent.change(screen.getByLabelText("Horário"), { target: { value: "09:00" } });
    fireEvent.click(screen.getByRole("button", { name: "Confirmar agendamento" }));
    expect(onAgendar).toHaveBeenCalledWith("2026-12-05T12:00:00.000Z");
  });

  it("hoje a menos de 15 minutos: recusa com a frase do horário e não agenda", () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-04T12:00:00Z"));
    const onAgendar = abrir();
    fireEvent.change(screen.getByLabelText("Data"), { target: { value: "2026-12-04" } });
    fireEvent.change(screen.getByLabelText("Horário"), { target: { value: "09:10" } });
    fireEvent.click(screen.getByRole("button", { name: "Confirmar agendamento" }));
    expect(onAgendar).not.toHaveBeenCalled();
    expect(screen.getByText("Escolha um horário com pelo menos 15 minutos de antecedência.")).toBeTruthy();
  });

  it("sem data: pede a data", () => {
    const onAgendar = abrir();
    fireEvent.change(screen.getByLabelText("Horário"), { target: { value: "10:00" } });
    fireEvent.click(screen.getByRole("button", { name: "Confirmar agendamento" }));
    expect(onAgendar).not.toHaveBeenCalled();
    expect(screen.getByText("Escolha uma data de hoje em diante.")).toBeTruthy();
  });

  it("campanha agendada: 'Agendada para dd/mm às HH:MM' no fuso da empresa", () => {
    expect(textoDoAgendamento("2026-12-06T01:30:00.000Z", FUSO, (s) => s)).toBe("Agendada para 05/12 às 22:30");
  });
});

describe("Enviar um teste para mim", () => {
  function resposta(status: number, corpo: unknown) {
    return { ok: status < 400, status, json: async () => corpo } as Response;
  }

  it("enviando e depois enviado (role=status), que some em 6 s", async () => {
    let soltar: (r: Response) => void = () => {};
    const fetch = vi.fn(() => new Promise<Response>((ok) => (soltar = ok)));
    vi.stubGlobal("fetch", fetch);
    render(<BotaoTesteParaMim campanhaId="c1" ehAdmin={false} />);
    fireEvent.click(screen.getByRole("button", { name: "Enviar um teste para mim" }));
    expect((screen.getByRole("button", { name: "Enviando teste…" }) as HTMLButtonElement).disabled).toBe(true);
    const [url, init] = fetch.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("/api/v1/campaigns/c1/testar");
    expect(JSON.parse(String(init.body))).toEqual({ para_mim: true });

    vi.useFakeTimers();
    await act(async () => soltar(resposta(200, { data: { status: "sent", destino_mascarado: "(11) 9••••-1234" } })));
    expect(screen.getByRole("status").textContent).toBe("Teste enviado para (11) 9••••-1234.");
    act(() => vi.advanceTimersByTime(DURACAO_DO_AVISO_MS));
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("perfil sem WhatsApp: a frase; o link para IA › Avisos só para admin", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => resposta(422, { error: { code: "perfil_sem_whatsapp", message: "x" } })));
    const { unmount } = render(<BotaoTesteParaMim campanhaId="c1" ehAdmin={false} />);
    fireEvent.click(screen.getByRole("button", { name: "Enviar um teste para mim" }));
    const alerta = await screen.findByRole("alert");
    expect(alerta.textContent).toContain("Seu WhatsApp não está cadastrado. Um administrador cadastra em IA › Avisos.");
    expect(screen.queryByRole("link")).toBeNull();
    unmount();

    render(<BotaoTesteParaMim campanhaId="c1" ehAdmin />);
    fireEvent.click(screen.getByRole("button", { name: "Enviar um teste para mim" }));
    await screen.findByRole("alert");
    expect(screen.getByRole("link", { name: "Abrir IA › Avisos" }).getAttribute("href")).toBe("/app/ai/cases/avisos");
  });

  it("número desconectado, limite e falha: cada um com a sua frase em role=alert", async () => {
    const casos: Array<[number, unknown, string]> = [
      [409, { error: { code: "numero_desconectado", message: "x" } }, "O número desta campanha não está conectado."],
      [429, { error: { code: "rate_limited", message: "x" } }, "Você já mandou cinco testes"],
      [422, { error: { code: "falha", message: "O número já chegou ao limite de mensagens de hoje." } }, "limite de mensagens de hoje"],
    ];
    for (const [status, corpo, trecho] of casos) {
      vi.stubGlobal("fetch", vi.fn(async () => resposta(status, corpo)));
      const { unmount } = render(<BotaoTesteParaMim campanhaId="c1" ehAdmin={false} />);
      fireEvent.click(screen.getByRole("button", { name: "Enviar um teste para mim" }));
      await waitFor(() => expect(screen.getByRole("alert").textContent).toContain(trecho));
      unmount();
    }
  });
});
