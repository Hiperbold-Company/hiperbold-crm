/**
 * Os dois botões novos do detalhe da campanha (parte B):
 *  - "Agendar": data e horário no fuso da empresa, com a régua do assistente
 *    (data de hoje em diante; hoje, só com 15 min de antecedência); sai o
 *    instante UTC para a ação `agendar`;
 *  - "Enviar um teste para mim": enviando → "Teste enviado para (11) 9••••-1234."
 *    (role=status, some em 6 s) ou o erro por código (role=alert); o link para
 *    IA › Avisos só aparece para admin. Uma tentativa só (o 429 é a resposta),
 *    com a organização da aba no header, e um envio por vez.
 */
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { definirOrgDaAba, HEADER_ORG_DA_ABA } from "@/lib/auth/org-da-aba";

import { DialogoAgendarCampanha, textoDoAgendamento } from "./_agendarCampanha";
import { BotaoTesteParaMim, DURACAO_DO_AVISO_MS, ErroDoTesteParaMim } from "./_testeParaMim";

vi.mock("@/hooks/i18n/useT", () => ({ useT: () => (chave: string) => chave }));

const FUSO = "America/Sao_Paulo";

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  definirOrgDaAba(null);
});

describe("Agendar", () => {
  function abrir(fuso = FUSO) {
    const onAgendar = vi.fn();
    render(<DialogoAgendarCampanha fuso={fuso} enviando={false} onAgendar={onAgendar} onFechar={vi.fn()} />);
    return onAgendar;
  }

  it("data e horário no futuro: manda o instante UTC do horário de Brasília", () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-04T12:00:00Z")); // 09:00 em Brasília
    const onAgendar = abrir();
    expect(screen.getByLabelText("Data").getAttribute("min")).toBe("2026-12-04");
    expect(screen.getByLabelText("Hora").getAttribute("step")).toBe("900");
    fireEvent.change(screen.getByLabelText("Data"), { target: { value: "2026-12-05" } });
    fireEvent.change(screen.getByLabelText("Hora"), { target: { value: "09:00" } });
    fireEvent.click(screen.getByRole("button", { name: "Confirmar agendamento" }));
    expect(onAgendar).toHaveBeenCalledWith("2026-12-05T12:00:00.000Z");
  });

  it("hoje a menos de 15 minutos: recusa com a frase do horário e não agenda", () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-04T12:00:00Z"));
    const onAgendar = abrir();
    fireEvent.change(screen.getByLabelText("Data"), { target: { value: "2026-12-04" } });
    fireEvent.change(screen.getByLabelText("Hora"), { target: { value: "09:10" } });
    fireEvent.click(screen.getByRole("button", { name: "Confirmar agendamento" }));
    expect(onAgendar).not.toHaveBeenCalled();
    expect(screen.getByText("Escolha um horário com pelo menos 15 minutos de antecedência.")).toBeTruthy();
  });

  it("os 15 minutos contam no relógio do clique, não no da abertura do diálogo", () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-04T12:00:00Z")); // 09:00
    const onAgendar = abrir();
    fireEvent.change(screen.getByLabelText("Data"), { target: { value: "2026-12-04" } });
    fireEvent.change(screen.getByLabelText("Hora"), { target: { value: "09:15" } });
    vi.setSystemTime(new Date("2026-12-04T12:05:00Z")); // a pessoa demorou 5 minutos
    fireEvent.click(screen.getByRole("button", { name: "Confirmar agendamento" }));
    expect(onAgendar).not.toHaveBeenCalled();
  });

  it("fuso inválido: agenda no padrão do produto (Brasília)", () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-04T12:00:00Z"));
    const onAgendar = abrir("Marte/Base");
    fireEvent.change(screen.getByLabelText("Data"), { target: { value: "2026-12-05" } });
    fireEvent.change(screen.getByLabelText("Hora"), { target: { value: "09:00" } });
    fireEvent.click(screen.getByRole("button", { name: "Confirmar agendamento" }));
    expect(onAgendar).toHaveBeenCalledWith("2026-12-05T12:00:00.000Z");
  });

  it("sem data: pede a data", () => {
    const onAgendar = abrir();
    fireEvent.change(screen.getByLabelText("Hora"), { target: { value: "10:00" } });
    fireEvent.click(screen.getByRole("button", { name: "Confirmar agendamento" }));
    expect(onAgendar).not.toHaveBeenCalled();
    expect(screen.getByText("Escolha uma data de hoje em diante.")).toBeTruthy();
  });

  it("campanha agendada: 'Agendada para dd/mm às HH:MM' no fuso da empresa; o ano só se não for o corrente", () => {
    const agora = new Date("2026-12-04T12:00:00Z");
    expect(textoDoAgendamento("2026-12-06T01:30:00.000Z", FUSO, (s) => s, { agora })).toBe("Agendada para 05/12 às 22:30");
    expect(textoDoAgendamento("2027-01-10T13:00:00.000Z", FUSO, (s) => s, { agora })).toBe(
      "Agendada para 10/01/2027 às 10:00",
    );
    expect(textoDoAgendamento("2026-12-06T01:30:00.000Z", "", (s) => s, { agora })).toBe("Agendada para 05/12 às 22:30");
    expect(textoDoAgendamento("2026-12-06T01:30:00.000Z", FUSO, (s) => s, { agora, tag: "en-US" })).toBe(
      "Agendada para 12/05 às 22:30",
    );
  });
});

describe("Enviar um teste para mim", () => {
  const json = (status: number, corpo: unknown, headers: Record<string, string> = {}) =>
    new Response(JSON.stringify(corpo), { status, headers: { "Content-Type": "application/json", ...headers } });

  it("enviando e depois enviado (role=status), que some em 6 s", async () => {
    let soltar: (r: Response) => void = () => {};
    const fetch = vi.fn(() => new Promise<Response>((ok) => (soltar = ok)));
    vi.stubGlobal("fetch", fetch);
    definirOrgDaAba({ orgId: "org-da-aba", nome: null, idioma: null });
    render(<BotaoTesteParaMim campanhaId="c1" ehAdmin={false} />);
    fireEvent.click(screen.getByRole("button", { name: "Enviar um teste para mim" }));
    expect((screen.getByRole("button", { name: "Enviando teste…" }) as HTMLButtonElement).disabled).toBe(true);
    await waitFor(() => expect(fetch).toHaveBeenCalled());
    const [url, init] = fetch.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("/api/v1/campaigns/c1/testar");
    expect(JSON.parse(String(init.body))).toEqual({ para_mim: true });
    const headers = init.headers as Record<string, string>;
    expect(headers[HEADER_ORG_DA_ABA]).toBe("org-da-aba");
    expect(headers["Idempotency-Key"]).toBeTruthy();

    vi.useFakeTimers();
    await act(async () => soltar(json(200, { data: { status: "sent", destino_mascarado: "(11) 9••••-1234" } })));
    expect(screen.getByRole("status").textContent).toBe("Teste enviado para (11) 9••••-1234.");
    act(() => vi.advanceTimersByTime(DURACAO_DO_AVISO_MS));
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("o timer de 6 s é limpo ao desmontar (nada roda depois)", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => json(200, { data: { destino_mascarado: "x" } })));
    const agendar = vi.spyOn(globalThis, "setTimeout");
    const limpar = vi.spyOn(globalThis, "clearTimeout");
    const { unmount } = render(<BotaoTesteParaMim campanhaId="c1" ehAdmin={false} />);
    fireEvent.click(screen.getByRole("button", { name: "Enviar um teste para mim" }));
    await screen.findByRole("status");
    const acharAviso = () => agendar.mock.calls.findIndex(([, ms]) => ms === DURACAO_DO_AVISO_MS);
    await waitFor(() => expect(acharAviso()).toBeGreaterThanOrEqual(0));
    const doAviso = acharAviso();
    const id = agendar.mock.results[doAviso]!.value as unknown;
    unmount();
    expect(limpar.mock.calls.some(([x]) => x === id)).toBe(true);
    agendar.mockRestore();
    limpar.mockRestore();
  });

  it("dois cliques seguidos: um envio só", async () => {
    let soltar: (r: Response) => void = () => {};
    const fetch = vi.fn(() => new Promise<Response>((ok) => (soltar = ok)));
    vi.stubGlobal("fetch", fetch);
    const obter = vi.fn(async () => "c1");
    render(<BotaoTesteParaMim obterCampanhaId={obter} ehAdmin={false} />);
    const botao = screen.getByRole("button", { name: "Enviar um teste para mim" });
    // No mesmo quadro: o React ainda não pintou o botão desabilitado.
    act(() => {
      botao.click();
      botao.click();
    });
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
    await act(async () => soltar(json(200, { data: { destino_mascarado: "x" } })));
    expect(obter).toHaveBeenCalledTimes(1);
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("429: uma tentativa só, a frase do limite (sem esperar o Retry-After)", async () => {
    const fetch = vi.fn(async () => json(429, { error: { code: "rate_limited" } }, { "Retry-After": "600" }));
    vi.stubGlobal("fetch", fetch);
    render(<BotaoTesteParaMim campanhaId="c1" ehAdmin={false} />);
    fireEvent.click(screen.getByRole("button", { name: "Enviar um teste para mim" }));
    await waitFor(() => expect(screen.getByRole("alert").textContent).toContain("Você já mandou cinco testes"));
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("429 do limite por hora: a frase do servidor diz qual limite", async () => {
    const frase = "Você já mandou 20 testes para você na última hora. Espere um pouco antes do próximo.";
    vi.stubGlobal("fetch", vi.fn(async () => json(429, { error: { code: "rate_limited", message: frase } })));
    render(<BotaoTesteParaMim campanhaId="c1" ehAdmin={false} />);
    fireEvent.click(screen.getByRole("button", { name: "Enviar um teste para mim" }));
    await waitFor(() => expect(screen.getByRole("alert").textContent).toBe(frase));
  });

  it("perfil sem WhatsApp: a frase; o link para IA › Avisos só para admin", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => json(422, { error: { code: "perfil_sem_whatsapp", message: "x" } })));
    const { unmount } = render(<BotaoTesteParaMim campanhaId="c1" ehAdmin={false} />);
    fireEvent.click(screen.getByRole("button", { name: "Enviar um teste para mim" }));
    const alerta = await screen.findByRole("alert");
    expect(alerta.textContent).toContain("Seu WhatsApp não está cadastrado. Um administrador cadastra em Agente de IA › Aviso no WhatsApp.");
    expect(screen.queryByRole("link")).toBeNull();
    unmount();

    render(<BotaoTesteParaMim campanhaId="c1" ehAdmin />);
    fireEvent.click(screen.getByRole("button", { name: "Enviar um teste para mim" }));
    await screen.findByRole("alert");
    expect(screen.getByRole("link", { name: "Abrir Aviso no WhatsApp" }).getAttribute("href")).toBe("/app/ai/cases/avisos");
  });

  it("número desconectado e teste_falhou: cada um com a sua frase em role=alert", async () => {
    const casos: Array<[number, unknown, string]> = [
      [409, { error: { code: "numero_desconectado", message: "x" } }, "O número desta campanha não está conectado."],
      [
        422,
        { error: { code: "teste_falhou", message: "O número já chegou ao limite de mensagens de hoje." } },
        "limite de mensagens de hoje",
      ],
    ];
    for (const [status, corpo, trecho] of casos) {
      vi.stubGlobal("fetch", vi.fn(async () => json(status, corpo)));
      const { unmount } = render(<BotaoTesteParaMim campanhaId="c1" ehAdmin={false} />);
      fireEvent.click(screen.getByRole("button", { name: "Enviar um teste para mim" }));
      await waitFor(() => expect(screen.getByRole("alert").textContent).toContain(trecho));
      unmount();
    }
  });

  it("rede caiu: a frase genérica, sem texto cru do navegador", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => Promise.reject(new TypeError("Failed to fetch"))));
    render(<BotaoTesteParaMim campanhaId="c1" ehAdmin={false} />);
    fireEvent.click(screen.getByRole("button", { name: "Enviar um teste para mim" }));
    expect((await screen.findByRole("alert")).textContent).toBe("Não foi possível enviar o teste agora.");
  });

  it("a campanha salvou mas a imagem não: diz isso, e não testa", async () => {
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    const obter = vi.fn(async () => {
      throw new ErroDoTesteParaMim("A campanha foi salva, mas a imagem não.");
    });
    render(<BotaoTesteParaMim obterCampanhaId={obter} ehAdmin={false} />);
    fireEvent.click(screen.getByRole("button", { name: "Enviar um teste para mim" }));
    expect((await screen.findByRole("alert")).textContent).toBe("A campanha foi salva, mas a imagem não.");
    expect(fetch).not.toHaveBeenCalled();
  });
});
