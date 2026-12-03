/**
 * CONTADORES DOS AVISOS (leva 2, fase 3): "para quem vai" e "enviados na semana"
 * no aviso de agendamento; "avisos no mês" no aviso de casos.
 *
 * O banco é um dublê que GRAVA os filtros de cada contagem: o que se prova é a
 * pergunta feita ao banco (organização, status `enviado`, janela) e o que a
 * tela faz com a resposta, inclusive com a contagem falhando. NÃO prova a
 * aparência: jsdom não pinta.
 */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const apiGet = vi.hoisted(() => vi.fn());
vi.mock("@/lib/api/client", () => ({ apiClient: { get: apiGet } }));
vi.mock("@/app/app/agenda/avisos/_components/AvisoDeAgendamento", () => ({ AvisoDeAgendamento: () => <div /> }));
vi.mock("@/app/app/ai/cases/avisos/_components/AvisoNoWhatsApp", () => ({ AvisoNoWhatsApp: () => <div /> }));
vi.mock("@/app/app/ai/cases/avisos/_components/AvisoDeTransferencia", () => ({ AvisoDeTransferencia: () => <div /> }));

import { ListaDeAvisosDeAgendamento } from "@/app/app/agenda/avisos/_components/ListaDeAvisosDeAgendamento";
import { ListaDeAvisosDeCaso } from "@/app/app/ai/cases/avisos/_components/ListaDeAvisosDeCaso";
import { contarEnviadosNaSemana } from "@/lib/agenda/tela-do-aviso-de-agendamento";
import { contarAvisosNoMes } from "@/lib/escalacao/tela-do-aviso";

interface Consulta {
  tabela: string;
  filtros: Array<[string, string, unknown]>;
}

/** Um `db` que registra cada consulta e responde `count` (ou erro) por tabela. */
function bancoFalso(opcoes: { count?: number | ((c: Consulta) => number | null); erro?: boolean; timezone?: string }) {
  const consultas: Consulta[] = [];
  const db = {
    from(tabela: string) {
      const c: Consulta = { tabela, filtros: [] };
      const b: Record<string, unknown> = {};
      b.select = () => b;
      b.eq = (k: string, v: unknown) => (c.filtros.push(["eq", k, v]), b);
      b.gte = (k: string, v: unknown) => (c.filtros.push(["gte", k, v]), b);
      b.maybeSingle = async () => ({ data: { timezone: opcoes.timezone ?? "America/Sao_Paulo" }, error: null });
      b.then = (res: (v: unknown) => unknown) => {
        if (tabela !== "organizations") consultas.push(c);
        if (opcoes.erro) return Promise.resolve({ count: null, error: { message: "boom" } }).then(res);
        const n = typeof opcoes.count === "function" ? opcoes.count(c) : (opcoes.count ?? 0);
        return Promise.resolve({ count: n, error: null }).then(res);
      };
      return b;
    },
  };
  return { db: db as never, consultas };
}
const valor = (c: Consulta, k: string) => c.filtros.find(([, kk]) => kk === k)?.[2];

const ORG = "00000000-0000-4000-8000-0000000000aa";

describe("enviados na semana (aviso de agendamento)", () => {
  it("conta por aviso, só `enviado`, só a organização e só os últimos 7 dias", async () => {
    const agora = new Date("2026-12-01T15:00:00.000Z");
    const respostas: Record<string, number> = {
      "appointment.created": 5,
      "appointment.rescheduled": 2,
      "appointment.cancelled": 1,
    };
    const { db, consultas } = bancoFalso({ count: (c) => respostas[valor(c, "evento") as string] ?? 9 });
    const r = await contarEnviadosNaSemana(db, ORG, agora);
    expect(r).toEqual({ marcado: 5, remarcado: 2, cancelado: 1, resumo: 9 });
    expect(consultas).toHaveLength(4);
    for (const c of consultas) {
      expect(c.tabela).toBe("entregas_de_aviso_de_agendamento");
      expect(valor(c, "organization_id")).toBe(ORG);
      expect(valor(c, "status")).toBe("enviado");
      expect(valor(c, "enviado_em")).toBe("2026-11-24T15:00:00.000Z");
    }
    expect(consultas.map((c) => valor(c, "tipo")).sort()).toEqual(["aviso", "aviso", "aviso", "resumo"]);
  });

  it("falha na contagem vira null, não lança", async () => {
    const { db } = bancoFalso({ erro: true });
    await expect(contarEnviadosNaSemana(db, ORG, new Date())).resolves.toEqual({
      marcado: null,
      remarcado: null,
      cancelado: null,
      resumo: null,
    });
  });
});

describe("avisos no mês (aviso de casos)", () => {
  it("conta só `enviado` da organização desde o início do mês no fuso dela", async () => {
    // 01/12 01:00 UTC ainda é 30/11 em São Paulo: o mês corrente é novembro.
    const { db, consultas } = bancoFalso({ count: 7 });
    const n = await contarAvisosNoMes(db, ORG, new Date("2026-12-01T01:00:00.000Z"));
    expect(n).toBe(7);
    expect(consultas).toHaveLength(1);
    const c = consultas[0]!;
    expect(c.tabela).toBe("entregas_de_aviso_de_caso");
    expect(valor(c, "organization_id")).toBe(ORG);
    expect(valor(c, "status")).toBe("enviado");
    expect(valor(c, "enviado_em")).toBe("2026-11-01T03:00:00.000Z");
  });

  it("falha na contagem vira null, não lança", async () => {
    const { db } = bancoFalso({ erro: true });
    await expect(contarAvisosNoMes(db, ORG, new Date())).resolves.toBeNull();
  });
});

function montar(ui: React.ReactElement) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={qc}>{ui}</QueryClientProvider>);
}

describe("a tela de agendamento", () => {
  const configBase = {
    usa_numero_do_aviso_de_caso: false,
    channel_session_id: "c1",
    telefone: "+5535991485627",
    telefone_mascarado: "••••5627",
    grupo: null as string | null,
    ligado: true,
    atualizado_em: "2026-11-27T10:00:00Z",
  };
  const base = (extra: Record<string, unknown> = {}) => ({
    data: {
      config: configBase,
      aviso_de_caso: null,
      conexoes: [{ id: "c1", nome: "Vendas", status: "WORKING", aceitaMensagemLivre: true }],
      entregas: [],
      enviados_na_semana: { marcado: 5, remarcado: 2, cancelado: 0, resumo: 7 },
      fuso: "America/Sao_Paulo",
      ...extra,
    },
  });
  const semanaDasLinhas = () =>
    screen
      .getAllByRole("row")
      .slice(1)
      .map((l) => l.querySelectorAll("td")[3]?.textContent);

  beforeEach(() => apiGet.mockReset());
  afterEach(cleanup);

  it("mostra o número mascarado (nunca o inteiro) e o contador de cada aviso", async () => {
    apiGet.mockResolvedValue(base());
    montar(<ListaDeAvisosDeAgendamento />);
    await waitFor(() => expect(screen.getAllByText("••••5627")).toHaveLength(4));
    expect(screen.queryByText("+5535991485627")).toBeNull();
    expect(semanaDasLinhas()).toEqual(["5", "2", "0", "7"]);
  });

  it("mostra o nome do grupo quando há grupo salvo", async () => {
    apiGet.mockImplementation(async (url: string) =>
      String(url).includes("/groups")
        ? { data: [{ chatId: "120363@g.us", subject: "Equipe Agenda", enabled: true, enabledAt: null, presente: true }] }
        : base({ config: { ...configBase, grupo: "120363@g.us" } }),
    );
    montar(<ListaDeAvisosDeAgendamento />);
    expect((await screen.findAllByText("Grupo: Equipe Agenda")).length).toBe(4);
  });

  it("contagem que não veio vira traço e a tela segue de pé", async () => {
    apiGet.mockResolvedValue(
      base({ enviados_na_semana: { marcado: null, remarcado: null, cancelado: null, resumo: null } }),
    );
    montar(<ListaDeAvisosDeAgendamento />);
    await screen.findByText("Horário marcado");
    await waitFor(() => expect(apiGet).toHaveBeenCalled());
    await waitFor(() => expect(screen.getAllByText("••••5627")).toHaveLength(4));
    expect(semanaDasLinhas()).toEqual(["—", "—", "—", "—"]);
  });
});

describe("a tela de casos", () => {
  const estado = (avisos_no_mes?: number | null) => ({
    data: {
      config: {
        channel_session_id: "c1",
        telefone: "+5535991485627",
        rotulo: "Plantão",
        ligado: true,
        resposta_whatsapp_habilitada: false,
        atualizado_em: "2026-11-27T10:00:00Z",
        destino_modo: "fixo",
      },
      equipe: [],
      conexoes: [],
      avisos: [],
      pode_ligar: true,
      entregas: [],
      laco: {},
      avisos_no_mes,
    },
  });
  beforeEach(() => apiGet.mockReset());
  afterEach(cleanup);

  it("mostra os avisos do mês, rotulado como do aviso inteiro", async () => {
    apiGet.mockResolvedValue(estado(12));
    montar(<ListaDeAvisosDeCaso transferenciasLigadas />);
    const item = await screen.findByText("Avisos no mês (todos os avisos)");
    await waitFor(() => expect(item.closest("li")?.textContent).toContain("12"));
  });

  it("sem contagem: traço, e a lista continua", async () => {
    apiGet.mockResolvedValue(estado(null));
    montar(<ListaDeAvisosDeCaso transferenciasLigadas />);
    const item = await screen.findByText("Avisos no mês (todos os avisos)");
    await waitFor(() => expect(screen.getAllByText("Plantão").length).toBeGreaterThan(0));
    expect(item.closest("li")?.textContent).toContain("—");
    expect(screen.getByText("Aviso de caso")).toBeTruthy();
  });
});
