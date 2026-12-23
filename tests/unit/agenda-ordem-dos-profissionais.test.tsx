// @vitest-environment jsdom
/**
 * Quem atende primeiro, na configuração do serviço da agenda (migration 1303):
 * a tela mostra a ordem gravada, os botões a trocam e o que se salva é a ordem nova.
 */
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn() }));
vi.mock("@/lib/api/client", () => ({ apiClient: api }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));

import { ConfiguracaoDoServico } from "@/components/agenda/ConfiguracaoDoServico";
import { moverNaOrdem } from "@/components/agenda/ProfissionaisDoServico";

const TIPO = "10000000-0000-4000-8000-000000000001";
const ANA = "a0000000-0000-4000-8000-000000000001";
const BIA = "b0000000-0000-4000-8000-000000000002";
const CAIO = "c0000000-0000-4000-8000-000000000003";
const pessoas = [
  { id: ANA, nome: "Ana" },
  { id: BIA, nome: "Bia" },
  { id: CAIO, nome: "Caio" },
];

function servico(professionals: string[], extra: Record<string, unknown> = {}) {
  return {
    data: {
      service: {
        event_type_id: TIPO, service_revision: 3, service_enabled: true, is_active: true, requires_confirmation: false,
        booking_mode: "individual", service_capacity: null, service_timezone: "America/Sao_Paulo", duration_minutes: 30,
        destination_calendar_id: null, service_publication_mode: "none", professionals, resources: [], calendar_sources: [],
        schedule: [{ weekday: 2, on_date: null, timing_kind: "fixed", start_minute: 840, end_minute: null, duration_minutes: null, capacity_rule: "inherit", capacity_limit: null }],
        ...extra,
      },
      resources: [], calendars: [], blocks: [], preview: null,
    },
  };
}

async function abrir(professionals: string[], extra?: Record<string, unknown>) {
  api.get.mockResolvedValue(servico(professionals, extra));
  render(<ConfiguracaoDoServico typeId={TIPO} name="Avaliação" pessoas={pessoas} onClose={() => {}} />);
  return screen.findByRole("group", { name: "Quem atende, na ordem de preferência", hidden: true });
}
const botao = (area: HTMLElement, name: string) => within(area).getByRole("button", { name, hidden: true });
const ordemNaTela = (area: HTMLElement) =>
  [...area.querySelectorAll("li[data-pessoa]")].map((li) => li.querySelector("[title]")?.getAttribute("title"));

beforeEach(() => {
  api.get.mockReset();
  api.post.mockReset().mockResolvedValue({ data: { future_reservations: 0 } });
});
afterEach(cleanup);

describe("ordem de preferência entre profissionais", () => {
  it("mostra a ordem gravada, e Subir troca o que é salvo", async () => {
    const area = await abrir([CAIO, ANA, BIA]);
    expect(ordemNaTela(area)).toEqual(["Caio", "Ana", "Bia"]);

    fireEvent.click(botao(area, "Subir Bia"));
    expect(ordemNaTela(area)).toEqual(["Caio", "Bia", "Ana"]);
    fireEvent.click(screen.getByRole("button", { name: "Salvar programação" }));

    await waitFor(() => expect(api.post).toHaveBeenCalled());
    expect(api.post.mock.calls[0]?.[1].config.professionals).toEqual([CAIO, BIA, ANA]);
  });

  it("o primeiro não sobe e o último não desce", async () => {
    const area = await abrir([ANA, BIA]);
    expect(botao(area, "Subir Ana")).toHaveProperty("disabled", true);
    expect(botao(area, "Descer Ana")).toHaveProperty("disabled", false);
    expect(botao(area, "Descer Bia")).toHaveProperty("disabled", true);
  });

  it("Incluir entra no fim da lista e Tirar devolve aos outros", async () => {
    const area = await abrir([BIA]);
    // Com uma pessoa só a ordem não importa: nada de setas.
    expect(within(area).queryByRole("button", { name: "Subir Bia", hidden: true })).toBeNull();
    fireEvent.click(botao(area, "Incluir Ana"));
    expect(ordemNaTela(area)).toEqual(["Bia", "Ana"]);
    fireEvent.click(botao(area, "Tirar Bia"));
    expect(ordemNaTela(area)).toEqual(["Ana"]);
    expect(botao(area, "Incluir Bia")).toBeTruthy();
  });

  it("arrastar pela alça leva a pessoa para o lugar onde soltou", async () => {
    const area = await abrir([ANA, BIA, CAIO]);
    const linhas = area.querySelectorAll("li[data-pessoa]");
    const dataTransfer = { setData: vi.fn(), effectAllowed: "" };
    fireEvent.dragStart(linhas[2]!.querySelector("[draggable]")!, { dataTransfer });
    fireEvent.drop(linhas[0]!, { dataTransfer });
    expect(ordemNaTela(area)).toEqual(["Caio", "Ana", "Bia"]);
  });

  it("quem saiu da equipe aparece para poder ser tirado", async () => {
    const area = await abrir([ANA, "d0000000-0000-4000-8000-000000000004"]);
    expect(botao(area, "Tirar Pessoa fora da equipe")).toBeTruthy();
  });

  it("lista vazia diz a verdade em cada modo: o individual não abre sem profissional", async () => {
    const individual = await abrir([], { service_enabled: false });
    expect(individual.textContent).toContain("Inclua quem atende para abrir as reservas");
    cleanup();
    const coletivo = await abrir([], { booking_mode: "collective_unlimited" });
    expect(coletivo.textContent).toContain("a reserva não fica ligada a um profissional");
  });
});

describe("moverNaOrdem", () => {
  it("move sem perder ninguém e ignora destino fora da lista", () => {
    expect(moverNaOrdem(["a", "b", "c"], 2, 0)).toEqual(["c", "a", "b"]);
    expect(moverNaOrdem(["a", "b"], 0, -1)).toEqual(["a", "b"]);
    expect(moverNaOrdem(["a", "b"], 1, 2)).toEqual(["a", "b"]);
  });
});
