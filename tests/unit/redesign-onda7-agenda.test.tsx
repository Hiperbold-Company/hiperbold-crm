import { readFileSync } from "node:fs";
import { join } from "node:path";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { AgendaClient } from "@/app/app/agenda/_client";
import type { Agendamento, Pessoa } from "@/components/agenda/tipos";
import { ProvedorDoRedesign } from "@/lib/redesign/contexto";

/**
 * Onda 7 — Agenda igual ao protótipo v49 com a chave LIGADA.
 *
 * (a) Desligada: o cabeçalho de antes (h1 "Agendamentos", avatares do filtro,
 *     histórico com as abas acima da grade, "Mês" no alternador) e nenhuma
 *     marca `data-rd-*` nova.
 * (b) Ligada: título "Agenda", "N agendamentos pela frente", "Novo agendamento"
 *     no topo, ‹ Hoje ›, "Toda a equipe", Dia/Semana/Lista, "Mais opções" e
 *     "N marcados" no topo de cada dia. "Lista" troca a grade pelo histórico
 *     (as abas Próximos/Aguardando seguem alcançáveis por ali).
 */

beforeAll(() => {
  Object.defineProperty(window, "matchMedia", {
    writable: true,
    value: (query: string) => ({
      matches: false,
      media: query,
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    }),
  });
});

vi.mock("next/navigation", () => ({
  useRouter: () => ({
    push: vi.fn(),
    replace: vi.fn(),
    back: vi.fn(),
    forward: vi.fn(),
    refresh: vi.fn(),
    prefetch: vi.fn(),
  }),
  useSearchParams: () => new URLSearchParams(),
  usePathname: () => "/app/agenda",
}));

vi.mock("@/hooks/auth/AuthProvider", () => ({
  usePermission: () => true,
  useAuth: () => ({ user: { id: "u1" }, activeOrg: { id: "o1", role: "agent" } }),
}));

const traduzir = Object.assign((texto: string) => texto, { t: (texto: string) => texto });
vi.mock("@/hooks/i18n/useT", () => ({ useT: () => traduzir }));

vi.mock("@/hooks/i18n/useLocaleDeData", async () => {
  const { ptBR } = await import("date-fns/locale");
  return { useLocaleDeData: () => ptBR, useTagDeIdioma: () => "pt-BR" };
});

vi.mock("@/hooks/agenda/useHorariosLivres", () => ({
  useHorariosLivres: () => ({
    data: { slots: [], fuso_da_regra: "America/Sao_Paulo", publicou_horarios: true },
    isError: false,
    isLoading: false,
  }),
}));

const estado: { agendamentos: Agendamento[]; futuros: Agendamento[]; pessoas: Pessoa[] } = {
  agendamentos: [],
  futuros: [],
  pessoas: [],
};

// Responde PELO RECORTE: a janela longa (a do resumo, ~60 dias a partir de agora)
// devolve `futuros`; a da grade (uma semana) devolve `agendamentos`. Assim o
// teste prova que "pela frente" vem da consulta própria, não da semana na tela.
vi.mock("@/hooks/agenda/useAgendamentos", () => ({
  useAgendamentos: (r: { de: string; ate: string } | null) => ({
    data:
      r && Date.parse(r.ate) - Date.parse(r.de) > 20 * 86_400_000 ? estado.futuros : estado.agendamentos,
    isError: false,
    isLoading: false,
  }),
}));

vi.mock("@/hooks/agenda/useMarcarAgendamento", () => ({
  useMarcarAgendamento: () => ({ mutateAsync: vi.fn(), isPending: false }),
}));

vi.mock("@/hooks/agenda/useRemarcarAgendamento", () => ({
  useRemarcarAgendamento: () => ({ mutateAsync: vi.fn(), isPending: false }),
  useCancelarAgendamento: () => ({ mutateAsync: vi.fn(), isPending: false }),
  useRegistrarDesfecho: () => ({ mutateAsync: vi.fn(), isPending: false }),
}));

vi.mock("@/hooks/agenda/usePessoasDaAgenda", () => ({
  usePessoasDaAgenda: () => ({ data: estado.pessoas, isError: false, isLoading: false }),
}));

vi.mock("@/lib/agenda/vinculo-da-marcacao", () => ({
  useVinculoDaMarcacao: () => ({
    vinculo: { contact: null, conversation: null },
    registrarRota: vi.fn(() => false),
    reiniciar: vi.fn(),
    escolher: vi.fn(),
    escolherVinculo: vi.fn(),
  }),
}));

const TIPOS = [
  { id: "tipo-1", nome: "Consulta", duracaoMin: 30, donoId: null, localKind: null, localDetalhes: null },
];

const PESSOAS: Pessoa[] = [
  { id: "p-1", nome: "Ana", trilha: 1 },
  { id: "p-2", nome: "Bruno", trilha: 2 },
];

function compromisso(
  id: string,
  comeca: string,
  termina: string,
  responsavelId = "p-1",
  quemSeraAtendido?: string,
): Agendamento {
  return {
    id,
    titulo: "Consulta",
    responsavelId,
    comeca,
    termina,
    origem: "ui",
    situacao: "confirmed",
    quemSeraAtendido,
  } as Agendamento;
}

function montar(ligado: boolean) {
  const cliente = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  return render(
    <ProvedorDoRedesign ligado={ligado}>
      <QueryClientProvider client={cliente}>
        <AgendaClient
          fusoDaAgenda="America/Sao_Paulo"
          fusoDeApresentacao="America/Sao_Paulo"
          hojeNaOrganizacao="2026-09-16"
          googleConfigurado={false}
          faltaNoGoogle={[]}
          tiposIniciais={TIPOS}
          agendamentosIniciais={[]}
          usuarioId="p-1"
          podeMarcar
        />
      </QueryClientProvider>
    </ProvedorDoRedesign>,
  );
}

beforeEach(() => {
  estado.pessoas = PESSOAS;
  estado.agendamentos = [
    // No dia da grade (quarta 16/09/2026) — já passou: conta em "marcados", não em "pela frente".
    compromisso("a-1", "2026-09-16T10:00:00-03:00", "2026-09-16T11:00:00-03:00", "p-1", "Ana Paula"),
  ];
  // Só a consulta do resumo os traz: nenhum está na semana da grade.
  estado.futuros = [
    compromisso("a-2", "2099-01-05T10:00:00-03:00", "2099-01-05T11:00:00-03:00", "p-2"),
    compromisso("a-3", "2099-01-06T10:00:00-03:00", "2099-01-06T11:00:00-03:00", "p-1"),
    { ...compromisso("a-4", "2099-01-07T10:00:00-03:00", "2099-01-07T11:00:00-03:00"), situacao: "cancelled" },
  ];
});

describe("Agenda (onda 7) — chave desligada: a tela de antes", () => {
  it("mantém cabeçalho, filtro de avatares, histórico e o 'Mês' no alternador", () => {
    const { container } = montar(false);
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("Agendamentos");
    expect(screen.queryByTestId("cabecalho-da-agenda")).toBeNull();
    expect(screen.queryByTestId("agendamentos-pela-frente")).toBeNull();
    expect(screen.queryByTestId("visao-lista")).toBeNull();
    expect(screen.getByTestId("visao-mes")).toBeTruthy();
    expect(screen.getByTestId("botao-pessoa-p-1")).toBeTruthy();
    expect(screen.getByText("Próximos")).toBeTruthy();
    expect(screen.getByTestId("grade-da-agenda")).toBeTruthy();
    expect(screen.queryAllByTestId("coluna-contagem")).toHaveLength(0);
    expect(container.querySelector("[data-rd-agenda]")).toBeNull();
    // Desligada: o dia da semana segue como o date-fns o dá (por extenso no pt-BR).
    expect(container.querySelector('[data-testid="coluna-dia-2026-09-13"] span')?.textContent).toBe("domingo");
    expect(screen.queryByTestId("agenda-no-celular")).toBeNull();
    // Hora de 48px: 10:00 fica 3h abaixo das 7h.
    expect(screen.getByTestId("agendamento-a-1").style.top).toBe("144px");
  });
});

describe("Agenda (onda 7) — chave ligada: as peças do protótipo", () => {
  it("topo com título, resumo, 'Novo agendamento', ‹ Hoje ›, equipe e Dia/Semana/Lista", () => {
    const { container } = montar(true);
    const topo = screen.getByTestId("cabecalho-da-agenda");
    expect(topo.getAttribute("data-rd-agenda")).toBe("topo");
    expect(within(topo).getByRole("heading", { level: 1 }).textContent).toBe("Agenda");
    expect(screen.getByTestId("agendamentos-pela-frente").textContent).toBe("2 agendamentos pela frente");
    expect(topo.contains(screen.getByTestId("novo-agendamento"))).toBe(true);
    expect(screen.getByTestId("ir-para-hoje").textContent).toBe("Hoje");
    expect(screen.getByLabelText("Período anterior")).toBeTruthy();
    expect(screen.getByLabelText("Próximo período")).toBeTruthy();

    const equipe = screen.getByTestId("filtro-de-pessoas") as HTMLSelectElement;
    expect(equipe.options[0]?.textContent).toBe("Toda a equipe");
    expect(Array.from(equipe.options).map((o) => o.textContent)).toEqual(["Toda a equipe", "Ana", "Bruno"]);

    const abas = within(screen.getByTestId("alternador-de-visao"))
      .getAllByRole("tab")
      .map((b) => b.textContent);
    expect(abas).toEqual(["Dia", "Semana", "Lista"]);
    expect(screen.getByTestId("visao-semana").getAttribute("aria-selected")).toBe("true");
    expect(screen.getByLabelText("Mais opções")).toBeTruthy();

    // Grade por horas sem o histórico em cima, e o topo de cada dia com a contagem.
    expect(screen.getByTestId("grade-da-agenda")).toBeTruthy();
    expect(screen.queryByText("Próximos")).toBeNull();
    const coluna = container.querySelector('[data-testid="coluna-dia-2026-09-16"]');
    expect(coluna?.querySelector('[data-testid="coluna-contagem"]')?.textContent).toBe("1 marcado");
    const outra = container.querySelector('[data-testid="coluna-dia-2026-09-17"]');
    expect(outra?.querySelector('[data-testid="coluna-contagem"]')?.textContent).toBe("0 marcados");
  });

  it("o dia da semana tem 3 letras (DOM 22), nunca por extenso", () => {
    const { container } = montar(true);
    const topo = (dia: string) =>
      container.querySelector(`[data-testid="coluna-dia-${dia}"] [data-rd-agenda="coluna-topo"] > span`)?.textContent;
    expect(topo("2026-09-16")).toBe("qua");
    expect(topo("2026-09-13")).toBe("dom");
    expect(topo("2026-09-15")).toBe("ter");
    expect(topo("2026-09-19")).toBe("sáb");
  });

  it("cartão da grade: hora + avatar, contato e tipo; hora de 56px", () => {
    montar(true);
    const cartao = screen.getByTestId("agendamento-a-1");
    expect(cartao.style.top).toBe("168px");
    expect(cartao.querySelector('[data-rd-agenda="compromisso-hora"]')?.textContent).toBe("10:00 – 11:00");
    expect(cartao.querySelector('[data-rd-agenda="compromisso-avatar"]')?.textContent).toMatch(/^A/);
    expect(cartao.querySelector('[data-rd-agenda="compromisso-contato"]')?.textContent).toBe("Ana Paula");
    expect(cartao.querySelector('[data-rd-agenda="compromisso-tipo"]')?.textContent).toBe("Consulta");
  });

  it("acabamento: o dia da semana não trunca e a contagem some antes (regra no CSS)", () => {
    const css = readFileSync(join(process.cwd(), "app/globals.css"), "utf8");
    expect(css).toMatch(/\[data-rd-agenda="coluna-topo"\] > span:first-child \{[^}]*overflow: visible/);
    expect(css).toMatch(/@container \(max-width: 170px\) \{\s*\[data-redesign="ligado"\] \[data-rd-agenda="coluna-contagem"\] \{\s*display: none/);
  });

  it("celular: faixa de dias, cartões do dia e o '+'", () => {
    montar(true);
    const celular = screen.getByTestId("agenda-no-celular");
    const dias = within(celular).getAllByRole("tab");
    expect(dias).toHaveLength(7);
    expect(screen.getByTestId("celular-dia-2026-09-16").getAttribute("aria-selected")).toBe("true");
    expect(screen.getByTestId("celular-resumo").textContent).toBe("1 compromisso");
    const cartao = screen.getByTestId("celular-cartao-a-1");
    expect(cartao.textContent).toContain("10:00");
    expect(cartao.textContent).toContain("60 min");
    expect(cartao.textContent).toContain("Ana Paula");
    expect(cartao.textContent).toContain("Ana");
    expect(screen.getByTestId("celular-novo").getAttribute("aria-label")).toBe("Novo agendamento");
    expect(within(celular).getByRole("heading", { level: 1 }).textContent).toBe("Agenda");
    expect(screen.getByTestId("celular-hoje")).toBeTruthy();
    const filtro = screen.getByTestId("celular-filtro-de-pessoas") as HTMLSelectElement;
    expect(filtro.options[0]?.textContent).toBe("Toda a equipe");

    fireEvent.click(screen.getByTestId("celular-dia-2026-09-17"));
    expect(screen.getByTestId("celular-dia-2026-09-17").getAttribute("aria-selected")).toBe("true");
    expect(screen.getByTestId("celular-resumo").textContent).toBe("Sem compromissos");
    expect(within(celular).getByText("Dia livre")).toBeTruthy();

    // "Lista" no celular leva ao histórico com as abas.
    fireEvent.click(screen.getByTestId("celular-lista"));
    expect(screen.getByText("Próximos")).toBeTruthy();
  });

  it("'Lista' troca a grade pelo histórico com as abas; 'Semana' volta para a grade", () => {
    montar(true);
    fireEvent.click(screen.getByTestId("visao-lista"));
    expect(screen.getByTestId("visao-lista").getAttribute("aria-selected")).toBe("true");
    expect(screen.queryByTestId("grade-da-agenda")).toBeNull();
    expect(screen.getByText("Próximos")).toBeTruthy();

    fireEvent.click(screen.getByTestId("visao-semana"));
    expect(screen.getByTestId("grade-da-agenda")).toBeTruthy();
    expect(screen.queryByText("Próximos")).toBeNull();
  });

  it("'Toda a equipe' isola a pessoa escolhida, como os avatares de antes", () => {
    montar(true);
    const equipe = screen.getByTestId("filtro-de-pessoas") as HTMLSelectElement;
    fireEvent.change(equipe, { target: { value: "p-1" } });
    // Só a Ana: dos dois futuros, um é dela.
    expect(screen.getByTestId("agendamentos-pela-frente").textContent).toBe("1 agendamento pela frente");
  });

  it("resumo some quando a rota chega ao teto de 200 (seria um piso, não o total)", () => {
    estado.futuros = Array.from({ length: 200 }, (_, i) =>
      compromisso(`f-${i}`, "2099-02-01T10:00:00-03:00", "2099-02-01T11:00:00-03:00"),
    );
    montar(true);
    expect(screen.queryByTestId("agendamentos-pela-frente")).toBeNull();
  });
});
