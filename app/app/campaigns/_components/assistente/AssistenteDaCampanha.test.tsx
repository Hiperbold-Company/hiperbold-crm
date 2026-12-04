/**
 * O ASSISTENTE DE "NOVA CAMPANHA" EM CINCO PASSOS (redesign ligado).
 *
 * Mede o que a pessoa vê e o que sai para a API. Dublês só nas bordas: os hooks
 * de dados (rede de leitura) e o `fetch` (escrita: PATCH, ações e o teste). O
 * assistente, os campos, a validação e a corrente de gravação são os de verdade.
 */
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { PROVIDER_EM_QUE_O_NUMERO_E_A_CONEXAO } from "@/lib/channels/capabilities";
import { ProvedorDoRedesign } from "@/lib/redesign/contexto";

import { NovaCampanha } from "../../new/_client";

const CANAL = "55555555-5555-4555-8555-555555555555";
const CONTATO = "88888888-8888-4888-8888-888888888888";

const estado = vi.hoisted(() => ({
  push: vi.fn(),
  ordem: [] as string[],
  criar: vi.fn(),
  elegiveis: 12,
  previas: [] as Array<Record<string, unknown>>,
  toast: vi.fn(),
}));

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: estado.push, replace: vi.fn() }) }));
vi.mock("@/hooks/i18n/useT", () => ({ useT: () => (chave: string) => chave }));
vi.mock("sonner", () => ({ toast: { success: estado.toast, error: vi.fn() } }));
vi.mock("@/hooks/auth/AuthProvider", async (original) => ({
  ...((await original()) as Record<string, unknown>),
  useFusoDaOrganizacao: () => "America/Sao_Paulo",
  usePapelNaOrganizacao: () => "admin",
}));
vi.mock("@/hooks/campanhas/useCampanhas", () => ({
  useCriarCampanha: () => ({ mutateAsync: estado.criar, isPending: false }),
  usePreviaDaAudiencia: () => ({
    isPending: false,
    data: undefined,
    mutate: (corpo: Record<string, unknown>, opcoes?: { onSuccess?: (d: { elegiveis: number }) => void }) => {
      estado.previas.push(corpo);
      opcoes?.onSuccess?.({ elegiveis: estado.elegiveis });
    },
  }),
  useModelosDaCampanha: () => ({ data: { modo: "text", modelos: [] }, isLoading: false, isFetching: false, refetch: vi.fn() }),
}));
vi.mock("@/hooks/channels/useChannelSessions", () => ({
  useChannelSessions: () => ({
    data: [{ id: CANAL, provider: PROVIDER_EM_QUE_O_NUMERO_E_A_CONEXAO, display_name: "Número QR" }],
    isLoading: false,
  }),
  channelLabel: (c: { display_name?: string | null }) => c.display_name ?? "Número sem nome",
}));
vi.mock("@/hooks/campanhas/useDestinoDaCampanha", () => ({
  useFunis: () => ({ data: [], isLoading: false }),
  useEtapas: () => ({ data: [], isLoading: false }),
  useAgentesPublicados: () => ({ data: [], isLoading: false }),
}));
vi.mock("@/hooks/channels/usePacingKnobs", () => ({ usePacingKnobs: () => ({ data: undefined }) }));
vi.mock("@/hooks/contacts/useContactList", () => ({
  useContactList: () => ({
    data: { pages: [{ data: [{ id: CONTATO, display_name: "Ana Souza", name: null, phone_number: "+5511900000000" }] }] },
    isLoading: false,
    isError: false,
  }),
}));

const fetchMock = vi.fn();
const json = (corpo: unknown, status = 200) =>
  new Response(JSON.stringify(corpo), { status, headers: { "Content-Type": "application/json" } });

/** Respostas por "MÉTODO caminho"; o padrão é sucesso. */
let respostas: Record<string, Array<() => Response>> = {};

beforeEach(() => {
  estado.push.mockReset();
  estado.toast.mockReset();
  estado.ordem = [];
  estado.previas = [];
  estado.elegiveis = 12;
  estado.criar.mockReset().mockImplementation(async () => {
    estado.ordem.push("POST /api/v1/campaigns");
    return { id: "nova" };
  });
  respostas = {};
  fetchMock.mockReset().mockImplementation(async (url: string, init?: RequestInit) => {
    const chave = `${init?.method ?? "GET"} ${new URL(url, "http://x").pathname}`;
    estado.ordem.push(chave);
    const fila = respostas[chave];
    if (fila && fila.length > 0) return fila.shift()!();
    if (chave.endsWith("/testar")) return json({ data: { destino_mascarado: "(11) 9••••-1234" } });
    return json({ data: {} });
  });
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => {
  vi.unstubAllGlobals();
});

function ligado(children: ReactNode) {
  return <ProvedorDoRedesign ligado>{children}</ProvedorDoRedesign>;
}

const continuar = () => fireEvent.click(screen.getByRole("button", { name: "Continuar" }));
const titulo = (nome: string) => screen.getByRole("heading", { name: nome });

function passo1() {
  fireEvent.click(screen.getByRole("radio", { name: /API não oficial/ }));
  fireEvent.change(screen.getByLabelText("Nome da campanha"), { target: { value: "Promo" } });
  continuar();
}

async function passo2() {
  fireEvent.change(screen.getByLabelText("Com alguma destas etiquetas"), { target: { value: "vip" } });
  await screen.findByText("Cerca de {n} pessoas vão receber.".replace("{n}", "12"), undefined, { timeout: 2000 });
  continuar();
}

function passo3() {
  fireEvent.change(screen.getByLabelText("Texto da mensagem"), { target: { value: "Oi {{primeiro_nome}}" } });
  continuar();
}

async function ateORevisar() {
  render(ligado(<NovaCampanha />));
  passo1();
  await passo2();
  passo3();
  continuar(); // passo 4: "Agora"
  await screen.findByRole("heading", { name: "Revisar" });
}

describe("redesign desligado", () => {
  it("/new continua sendo o formulário de página, sem o assistente", () => {
    render(<NovaCampanha />);
    expect(screen.getByTestId("formulario-da-campanha")).toBeInTheDocument();
    expect(screen.queryByRole("list", { name: "Passos da campanha" })).not.toBeInTheDocument();
    expect(document.querySelector("[data-rd-campanha]")).toBeNull();
  });
});

describe("assistente: as peças do redesign", () => {
  it("todas as peças do plano estão marcadas com a chave ligada", async () => {
    await ateORevisar();
    // A previsão espera a contagem refeita depois da mensagem (400 ms).
    await waitFor(() => expect(document.querySelector('[data-rd-campanha="previsao"]')).not.toBeNull(), {
      timeout: 2000,
    });
    const pecas = [
      "assistente",
      "assistente-topo",
      "passos",
      "passo",
      "assistente-corpo",
      "passo-cabeca",
      "assistente-rodape",
      "publico-modo",
      "publico-contagem",
      "previa",
      "previa-balao",
      "teste",
      "quando",
      "janela",
      "previsao",
      "resumo",
      "resumo-linha",
    ];
    for (const peca of pecas) {
      expect(document.querySelector(`[data-rd-campanha="${peca}"]`), peca).not.toBeNull();
    }
    fireEvent.click(screen.getByRole("button", { name: "Alterar {item}".replace("{item}", "Público") }));
    fireEvent.click(screen.getByRole("radio", { name: "Uma lista que eu escolho" }));
    expect(document.querySelector('[data-rd-campanha="publico-lista"]')).not.toBeNull();
  });
});

describe("assistente: navegação", () => {
  it("⭐ avança pelos cinco passos com dados válidos", async () => {
    render(ligado(<NovaCampanha />));
    expect(screen.getByRole("dialog", { name: "Nova campanha" })).toBeInTheDocument();
    expect(titulo("Por onde esta campanha vai sair?")).toBeInTheDocument();
    passo1();
    expect(titulo("Quem recebe?")).toBeInTheDocument();
    expect(screen.getByText("Passo 2 de 5: Público")).toBeInTheDocument();
    await passo2();
    expect(titulo("O que a mensagem diz?")).toBeInTheDocument();
    passo3();
    expect(titulo("Quando enviar?")).toBeInTheDocument();
    continuar();
    expect(titulo("Revisar")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Preparar e começar" })).toBeInTheDocument();
  });

  it("Continuar com erro não avança e põe o foco no campo errado", () => {
    render(ligado(<NovaCampanha />));
    fireEvent.click(screen.getByRole("radio", { name: /API não oficial/ }));
    continuar();
    expect(titulo("Por onde esta campanha vai sair?")).toBeInTheDocument();
    const nome = screen.getByLabelText("Nome da campanha");
    expect(nome).toHaveAttribute("aria-invalid", "true");
    expect(nome).toHaveAttribute("aria-describedby", "nome-erro");
    expect(document.activeElement).toBe(nome);
    expect(screen.getByText("Dê um nome à campanha.")).toBeInTheDocument();
  });

  it("sem tipo escolhido: pede por onde enviar", () => {
    render(ligado(<NovaCampanha />));
    continuar();
    expect(screen.getByText("Escolha por onde enviar.")).toBeInTheDocument();
  });

  it("passo futuro não é clicável; passo feito é", () => {
    render(ligado(<NovaCampanha />));
    passo1();
    const itens = within(screen.getByRole("list", { name: "Passos da campanha" })).getAllByRole("listitem");
    expect(itens[1]).toHaveAttribute("aria-current", "step");
    expect(within(itens[2]!).queryByRole("button")).toBeNull();
    fireEvent.click(within(itens[0]!).getByRole("button"));
    expect(titulo("Por onde esta campanha vai sair?")).toBeInTheDocument();
  });

  it("no Revisar, 'Alterar' volta ao passo do item", async () => {
    await ateORevisar();
    fireEvent.click(screen.getByRole("button", { name: "Alterar {item}".replace("{item}", "Mensagem") }));
    expect(titulo("O que a mensagem diz?")).toBeInTheDocument();
  });
});

describe("assistente: público", () => {
  it("contagem zero bloqueia o Continuar", async () => {
    estado.elegiveis = 0;
    render(ligado(<NovaCampanha />));
    passo1();
    fireEvent.change(screen.getByLabelText("Com alguma destas etiquetas"), { target: { value: "ninguem" } });
    await screen.findByText("Ninguém entra com esses critérios.", undefined, { timeout: 2000 });
    continuar();
    expect(titulo("Quem recebe?")).toBeInTheDocument();
  });

  it("'Uma lista que eu escolho' grava incluir_contatos", async () => {
    render(ligado(<NovaCampanha />));
    passo1();
    fireEvent.click(screen.getByRole("radio", { name: "Uma lista que eu escolho" }));
    fireEvent.click(screen.getByRole("checkbox", { name: /Ana Souza/ }));
    expect(screen.getByTestId("contagem-dos-escolhidos")).toHaveTextContent("1 contato escolhido");
    await screen.findByText("Cerca de {n} pessoas vão receber.".replace("{n}", "12"), undefined, { timeout: 2000 });
    expect(estado.previas.at(-1)).toMatchObject({ audience_filter: { incluir_contatos: [CONTATO] } });
    continuar();
    passo3();
    continuar();
    fireEvent.click(screen.getByRole("button", { name: "Salvar rascunho" }));
    await waitFor(() => expect(estado.criar).toHaveBeenCalledTimes(1));
    expect(estado.criar.mock.calls[0]![0]).toMatchObject({ audience_filter: { incluir_contatos: [CONTATO] } });
  });

  it("trocar de modo limpa os critérios do anterior e avisa", async () => {
    render(ligado(<NovaCampanha />));
    passo1();
    fireEvent.change(screen.getByLabelText("Com alguma destas etiquetas"), { target: { value: "vip" } });
    fireEvent.click(screen.getByRole("radio", { name: "Por etapa do funil" }));
    expect(screen.getByText("Os critérios por etiquetas foram limpos.")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("radio", { name: "Por etiquetas" }));
    expect(screen.getByLabelText("Com alguma destas etiquetas")).toHaveValue("");
  });
});

describe("assistente: teste para mim", () => {
  it("⭐ o primeiro clique cria o rascunho e testa; o segundo edita (PATCH), sem outro POST", async () => {
    render(ligado(<NovaCampanha />));
    passo1();
    await passo2();
    fireEvent.change(screen.getByLabelText("Texto da mensagem"), { target: { value: "Oi" } });
    const botao = screen.getByRole("button", { name: "Enviar um teste para mim" });

    fireEvent.click(botao);
    await screen.findByText("Teste enviado para (11) 9••••-1234.");
    expect(estado.ordem).toEqual(["POST /api/v1/campaigns", "POST /api/v1/campaigns/nova/testar"]);

    estado.ordem = [];
    fireEvent.click(screen.getByRole("button", { name: "Enviar um teste para mim" }));
    await waitFor(() => expect(estado.ordem).toContain("POST /api/v1/campaigns/nova/testar"));
    expect(estado.ordem).toEqual(["PATCH /api/v1/campaigns/nova", "POST /api/v1/campaigns/nova/testar"]);
    expect(estado.criar).toHaveBeenCalledTimes(1);
  });
});

describe("assistente: revisar", () => {
  it("⭐ 'Preparar e começar' encadeia criar → preparar → iniciar, fecha e avisa", async () => {
    await ateORevisar();
    fireEvent.click(screen.getByRole("button", { name: "Preparar e começar" }));
    await waitFor(() => expect(estado.push).toHaveBeenCalledWith("/app/campaigns/nova"));
    expect(estado.ordem).toEqual([
      "POST /api/v1/campaigns",
      "POST /api/v1/campaigns/nova/preparar",
      "POST /api/v1/campaigns/nova/iniciar",
    ]);
    expect(estado.toast).toHaveBeenCalledWith("Campanha criada.");
  });

  it("com Agendar: 'Preparar e agendar' manda o scheduled_at do horário da empresa", async () => {
    render(ligado(<NovaCampanha />));
    passo1();
    await passo2();
    passo3();
    fireEvent.click(screen.getByRole("radio", { name: "Agendar" }));
    fireEvent.change(screen.getByLabelText("Data"), { target: { value: "2030-01-15" } });
    fireEvent.change(screen.getByLabelText("Horário"), { target: { value: "10:00" } });
    continuar();
    fireEvent.click(await screen.findByRole("button", { name: "Preparar e agendar" }));
    await waitFor(() => expect(estado.push).toHaveBeenCalledWith("/app/campaigns/nova"));
    const agendar = fetchMock.mock.calls.find(([url]) => String(url).endsWith("/agendar"));
    expect(JSON.parse(String(agendar![1].body))).toEqual({ scheduled_at: "2030-01-15T13:00:00.000Z" });
    expect(estado.ordem.at(-1)).toBe("POST /api/v1/campaigns/nova/agendar");
    expect(estado.toast).toHaveBeenCalledWith("Campanha agendada para 15/01 às 10:00.");
  });

  it("erro do servidor: a faixa aparece, o assistente fica aberto e 'Tentar de novo' segue de onde parou", async () => {
    respostas["POST /api/v1/campaigns/nova/iniciar"] = [
      () => json({ error: { code: "falha", message: "O número está desconectado." } }, 422),
    ];
    await ateORevisar();
    fireEvent.click(screen.getByRole("button", { name: "Preparar e começar" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("O número está desconectado.");
    expect(titulo("Revisar")).toBeInTheDocument();
    expect(estado.push).not.toHaveBeenCalled();

    estado.ordem = [];
    fireEvent.click(screen.getByRole("button", { name: "Tentar de novo" }));
    await waitFor(() => expect(estado.push).toHaveBeenCalledWith("/app/campaigns/nova"));
    // Já preparada: não grava nem prepara de novo.
    expect(estado.ordem).toEqual(["POST /api/v1/campaigns/nova/iniciar"]);
  });
});

describe("assistente: sair", () => {
  it("com algo preenchido, pede confirmação antes de sair", async () => {
    render(ligado(<NovaCampanha />));
    fireEvent.change(screen.getByLabelText("Nome da campanha"), { target: { value: "Promo" } });
    fireEvent.click(screen.getByRole("button", { name: "Cancelar" }));
    const confirmar = await screen.findByRole("alertdialog");
    expect(within(confirmar).getByText("Sair sem salvar?")).toBeInTheDocument();
    expect(estado.push).not.toHaveBeenCalled();
    await act(async () => {
      fireEvent.click(within(confirmar).getByRole("button", { name: "Sair" }));
    });
    expect(estado.push).toHaveBeenCalledWith("/app/campaigns");
  });

  it("sem nada preenchido, fecha direto", () => {
    render(ligado(<NovaCampanha />));
    fireEvent.click(screen.getByRole("button", { name: "Cancelar" }));
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
    expect(estado.push).toHaveBeenCalledWith("/app/campaigns");
  });
});
