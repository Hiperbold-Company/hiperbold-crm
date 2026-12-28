/**
 * O ASSISTENTE DE "NOVA CAMPANHA" EM CINCO PASSOS (redesign ligado).
 *
 * Mede o que a pessoa vê e o que sai para a API. Dublês só nas bordas: os hooks
 * de leitura (números, funis, contatos, modelos) e o `fetch` (toda escrita:
 * POST, PATCH, ações, mídia e o teste). A prévia de audiência é um dublê com
 * `mutate` ESTÁVEL e resposta assíncrona, para a espera de 400 ms e o descarte
 * de resposta velha serem exercitados de verdade. O assistente, os campos, a
 * validação, a corrente de gravação e o `apiClient` são os de verdade.
 */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { modoDeCampanhaDoCanal, PROVIDER_EM_QUE_O_NUMERO_E_A_CONEXAO, PROVIDERS_DE_TELEFONE } from "@/lib/channels/capabilities";
import { ProvedorDoRedesign } from "@/lib/redesign/contexto";

import { EditarCampanha } from "../../[id]/edit/_client";
import { NovaCampanha } from "../../new/_client";

const CANAL = "55555555-5555-4555-8555-555555555555";
const CONTATO = "88888888-8888-4888-8888-888888888888";
const ANTIGO = "99999999-9999-4999-8999-999999999999";
const OFICIAL = PROVIDERS_DE_TELEFONE.find((p) => modoDeCampanhaDoCanal(p) === "template")!;

type Pedido = {
  corpo: Record<string, unknown>;
  opcoes?: { onSuccess?: (d: { elegiveis: number }) => void; onError?: (e: unknown) => void };
};

const estado = vi.hoisted(() => ({
  push: vi.fn(),
  ordem: [] as string[],
  elegiveis: 12,
  previas: [] as Array<Record<string, unknown>>,
  pendentes: [] as Pedido[],
  responderSozinho: true,
  falharPrevia: false,
  toast: vi.fn(),
  provider: "",
  campanha: null as Record<string, unknown> | null,
  buscas: [] as Array<Record<string, unknown>>,
  proximaPagina: vi.fn(),
  temMaisPaginas: false,
  modelos: null as unknown,
}));

/** O `mutate` da prévia: o MESMO a cada render, e responde depois (como a rede). */
const mutateDaPrevia = vi.hoisted(() => (corpo: Record<string, unknown>, opcoes?: Pedido["opcoes"]) => {
  estado.previas.push(corpo);
  const pedido = { corpo, opcoes };
  if (!estado.responderSozinho) {
    estado.pendentes.push(pedido);
    return;
  }
  setTimeout(() => {
    if (estado.falharPrevia) opcoes?.onError?.(new Error("x"));
    else opcoes?.onSuccess?.({ elegiveis: estado.elegiveis });
  }, 0);
});

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: estado.push, replace: vi.fn() }) }));
vi.mock("@/hooks/i18n/useT", () => ({ useT: () => (chave: string) => chave }));
vi.mock("sonner", () => ({ toast: { success: estado.toast, error: vi.fn() } }));
vi.mock("@/hooks/auth/AuthProvider", async (original) => ({
  ...((await original()) as Record<string, unknown>),
  useFusoDaOrganizacao: () => "America/Sao_Paulo",
  usePapelNaOrganizacao: () => "admin",
  // O aviso de etiqueta do passo Público lê a organização; sem ela, não consulta.
  useActiveOrg: () => null,
}));
vi.mock("@/hooks/campanhas/useCampanhas", () => ({
  useCriarCampanha: () => ({ mutateAsync: vi.fn(), isPending: false }),
  useCampanha: () => ({ data: estado.campanha, isLoading: false }),
  useEditarCampanha: () => ({ mutateAsync: vi.fn(), isPending: false }),
  usePreviaDaAudiencia: () => ({ isPending: false, data: undefined, mutate: mutateDaPrevia }),
  useModelosDaCampanha: (canal: string) => ({
    data: estado.modelos && canal ? estado.modelos : { modo: "text", modelos: [] },
    isLoading: false,
    isFetching: false,
    refetch: vi.fn(),
  }),
}));
vi.mock("@/hooks/channels/useChannelSessions", () => ({
  useChannelSessions: () => ({
    data: [{ id: CANAL, provider: estado.provider, display_name: "Número" }],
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
  useContactList: (filtros: Record<string, unknown>) => {
    estado.buscas.push(filtros);
    return {
      data: { pages: [{ data: [{ id: CONTATO, display_name: "Ana Souza", name: null, phone_number: "+5511900000000" }] }] },
      isLoading: false,
      isError: false,
      hasNextPage: estado.temMaisPaginas,
      isFetchingNextPage: false,
      fetchNextPage: estado.proximaPagina,
    };
  },
}));

const fetchMock = vi.fn();
const json = (corpo: unknown, status = 200) =>
  new Response(JSON.stringify(corpo), { status, headers: { "Content-Type": "application/json" } });

/** Respostas por "MÉTODO caminho"; o padrão é sucesso. */
let respostas: Record<string, Array<() => Response | Promise<Response>>> = {};
let statusNoServidor = "draft";
let qc: QueryClient;

const chamadas = (chave: string) =>
  fetchMock.mock.calls.filter(([url, init]) => `${(init as RequestInit | undefined)?.method ?? "GET"} ${new URL(String(url), "http://x").pathname}` === chave);
const corpoDe = (chamada: unknown[]) => JSON.parse(String((chamada[1] as RequestInit).body)) as Record<string, unknown>;
const cabecalhos = (chamada: unknown[]) => (chamada[1] as RequestInit).headers as Record<string, string>;

beforeEach(() => {
  estado.push.mockReset();
  estado.toast.mockReset();
  estado.ordem = [];
  estado.previas = [];
  estado.pendentes = [];
  estado.responderSozinho = true;
  estado.falharPrevia = false;
  estado.elegiveis = 12;
  estado.provider = PROVIDER_EM_QUE_O_NUMERO_E_A_CONEXAO;
  estado.campanha = null;
  estado.buscas = [];
  estado.proximaPagina.mockReset();
  estado.temMaisPaginas = false;
  estado.modelos = null;
  statusNoServidor = "draft";
  respostas = {};
  qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  fetchMock.mockReset().mockImplementation(async (url: string, init?: RequestInit) => {
    const chave = `${init?.method ?? "GET"} ${new URL(url, "http://x").pathname}`;
    estado.ordem.push(chave);
    const fila = respostas[chave];
    if (fila && fila.length > 0) return fila.shift()!();
    if (chave === "POST /api/v1/campaigns") return json({ data: { id: "nova" } }, 201);
    if (chave.endsWith("/testar")) return json({ data: { destino_mascarado: "(11) 9••••-1234" } });
    if (chave.startsWith("GET /api/v1/campaigns/")) return json({ data: { id: "nova", status: statusNoServidor } });
    if (chave.startsWith("GET /api/v1/contacts/"))
      return json({ data: { id: ANTIGO, display_name: "Bruno Lima", name: null, phone_number: null } });
    return json({ data: {} });
  });
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

function ligado(children: ReactNode) {
  return (
    <QueryClientProvider client={qc}>
      <ProvedorDoRedesign ligado>{children}</ProvedorDoRedesign>
    </QueryClientProvider>
  );
}

/** Clica no passo pelo nome, na barra de passos. */
const irAoPasso = (nome: string) =>
  fireEvent.click(within(screen.getByRole("list", { name: "Passos da campanha" })).getByRole("button", { name: new RegExp(nome) }));
const continuar = () => fireEvent.click(screen.getByRole("button", { name: "Continuar" }));
const titulo = (nome: string) => screen.getByRole("heading", { name: nome });
const pessoasVaoReceber = (n: number) => "Cerca de {n} pessoas vão receber.".replace("{n}", String(n));

function passo1() {
  fireEvent.click(screen.getByRole("radio", { name: /API não oficial/ }));
  fireEvent.change(screen.getByLabelText("Nome da campanha"), { target: { value: "Promo" } });
  continuar();
}

async function passo2() {
  fireEvent.change(screen.getByLabelText("Com alguma destas tags"), { target: { value: "vip" } });
  await screen.findByText(pessoasVaoReceber(12), undefined, { timeout: 2000 });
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

const RASCUNHO = {
  id: "c9",
  name: "Rascunho antigo",
  status: "draft",
  channel_session_id: CANAL,
  channel_session_ids: [],
  base_legal: "consent",
  lia_ref: null,
  audience_filter: { com_alguma_tag: ["vip"], incluir_contatos: [ANTIGO], limite: 100 },
  message_body: "",
  message_mode: "text",
  provider_template_name: null,
  provider_template_language: null,
  provider_template_variables: null,
  pipeline_id: null,
  stage_id: null,
  agent_id: null,
  intervalo_segundos: null,
  intervalo_variacao_segundos: 0,
  janela_inicio_hora: null,
  janela_fim_hora: null,
  teto_diario: null,
  teto_horario: null,
  velocidade: "gradual",
  media_storage_path: null,
};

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
    await waitFor(() => expect(document.querySelector('[data-rd-campanha="previsao"]')).not.toBeNull());
    for (const peca of pecas) {
      expect(document.querySelector(`[data-rd-campanha="${peca}"]`), peca).not.toBeNull();
    }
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

  it("depois de corrigir o erro, o passo seguinte põe o foco no título (o erro velho não o rouba)", async () => {
    render(ligado(<NovaCampanha />));
    fireEvent.click(screen.getByRole("radio", { name: /API não oficial/ }));
    continuar();
    fireEvent.change(screen.getByLabelText("Nome da campanha"), { target: { value: "Promo" } });
    continuar();
    await waitFor(() => expect(document.activeElement).toBe(titulo("Quem recebe?")));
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

describe("assistente: público e contagem", () => {
  it("contagem zero bloqueia o Continuar", async () => {
    estado.elegiveis = 0;
    render(ligado(<NovaCampanha />));
    passo1();
    fireEvent.change(screen.getByLabelText("Com alguma destas tags"), { target: { value: "ninguem" } });
    await screen.findByText("Ninguém entra com esses critérios.", undefined, { timeout: 2000 });
    continuar();
    expect(titulo("Quem recebe?")).toBeInTheDocument();
  });

  it("espera 400 ms depois da última tecla e conta uma vez só, com o filtro final", async () => {
    render(ligado(<NovaCampanha />));
    passo1();
    const campo = screen.getByLabelText("Com alguma destas tags");
    fireEvent.change(campo, { target: { value: "v" } });
    fireEvent.change(campo, { target: { value: "vi" } });
    fireEvent.change(campo, { target: { value: "vip" } });
    expect(estado.previas).toHaveLength(0);
    await screen.findByText(pessoasVaoReceber(12), undefined, { timeout: 2000 });
    expect(estado.previas).toHaveLength(1);
    expect(estado.previas[0]).toMatchObject({ audience_filter: { com_alguma_tag: ["vip"] } });
  });

  it("resposta velha é descartada: vale a do filtro atual", async () => {
    estado.responderSozinho = false;
    render(ligado(<NovaCampanha />));
    passo1();
    const campo = screen.getByLabelText("Com alguma destas tags");
    fireEvent.change(campo, { target: { value: "vip" } });
    await waitFor(() => expect(estado.pendentes).toHaveLength(1), { timeout: 2000 });
    fireEvent.change(campo, { target: { value: "cliente" } });
    await waitFor(() => expect(estado.pendentes).toHaveLength(2), { timeout: 2000 });
    act(() => estado.pendentes[0]!.opcoes?.onSuccess?.({ elegiveis: 99 }));
    expect(screen.queryByText(pessoasVaoReceber(99))).not.toBeInTheDocument();
    act(() => estado.pendentes[1]!.opcoes?.onSuccess?.({ elegiveis: 7 }));
    expect(screen.getByText(pessoasVaoReceber(7))).toBeInTheDocument();
  });

  it("enquanto conta, o Continuar espera (desabilitado, 'Contando…')", async () => {
    estado.responderSozinho = false;
    render(ligado(<NovaCampanha />));
    passo1();
    fireEvent.change(screen.getByLabelText("Com alguma destas tags"), { target: { value: "vip" } });
    const botao = screen.getByRole("button", { name: "Contando…" });
    expect(botao).toBeDisabled();
    await waitFor(() => expect(estado.pendentes).toHaveLength(1), { timeout: 2000 });
    act(() => estado.pendentes[0]!.opcoes?.onSuccess?.({ elegiveis: 3 }));
    expect(screen.getByRole("button", { name: "Continuar" })).toBeEnabled();
  });

  it("falha na contagem: 'Não foi possível contar agora.' com 'Tentar de novo', que conta outra vez", async () => {
    estado.falharPrevia = true;
    render(ligado(<NovaCampanha />));
    passo1();
    fireEvent.change(screen.getByLabelText("Com alguma destas tags"), { target: { value: "vip" } });
    await screen.findByText("Não foi possível contar agora.", undefined, { timeout: 2000 });
    expect(screen.queryByText("Escolha um critério para ver quantas pessoas recebem.")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Continuar" })).toBeEnabled();
    estado.falharPrevia = false;
    fireEvent.click(screen.getByRole("button", { name: "Tentar de novo" }));
    await screen.findByText(pessoasVaoReceber(12), undefined, { timeout: 2000 });
    expect(estado.previas).toHaveLength(2);
  });

  it("no Revisar, contagem que falhou não fica 'Contando…' para sempre", async () => {
    render(ligado(<NovaCampanha />));
    passo1();
    await passo2();
    estado.falharPrevia = true;
    passo3();
    continuar();
    // Volta ao público, muda o critério e a recontagem falha.
    fireEvent.click(screen.getByRole("button", { name: "Alterar {item}".replace("{item}", "Público") }));
    fireEvent.change(screen.getByLabelText("Com alguma destas tags"), { target: { value: "vip, cliente" } });
    await screen.findByText("Não foi possível contar agora.", undefined, { timeout: 2000 });
    continuar();
    continuar();
    continuar();
    await screen.findByRole("heading", { name: "Revisar" });
    expect(screen.getByText(/não foi possível contar agora/)).toBeInTheDocument();
    expect(screen.queryByText(/Contando…/)).not.toBeInTheDocument();
  });

  it("digitar a mensagem (sem imagem) não reconta o público", async () => {
    render(ligado(<NovaCampanha />));
    passo1();
    await passo2();
    const antes = estado.previas.length;
    fireEvent.change(screen.getByLabelText("Texto da mensagem"), { target: { value: "Oi" } });
    fireEvent.change(screen.getByLabelText("Texto da mensagem"), { target: { value: "Oi, tudo bem?" } });
    await new Promise((r) => setTimeout(r, 500));
    expect(estado.previas).toHaveLength(antes);
  });

  it("digitar mensagem COM variável reconta o público (a prévia exclui por variável ausente)", async () => {
    render(ligado(<NovaCampanha />));
    passo1();
    await passo2();
    const antes = estado.previas.length;
    fireEvent.change(screen.getByLabelText("Texto da mensagem"), { target: { value: "Oi {{nome}}" } });
    await waitFor(() => expect(estado.previas.length).toBeGreaterThan(antes), { timeout: 2000 });
    expect(estado.previas.at(-1)).toMatchObject({ message_body: "Oi {{nome}}" });
  });

  it("⭐ com imagem, o passo 3 mostra o contador de 1024, não avança acima do teto e a contagem leva com_imagem (D-251)", async () => {
    render(ligado(<NovaCampanha />));
    passo1();
    await passo2();
    fireEvent.change(screen.getByLabelText("Texto da mensagem"), { target: { value: "a".repeat(1025) } });
    await act(async () => {
      fireEvent.change(screen.getByLabelText(/Escolher imagem/i, { selector: "input" }), {
        target: { files: [new File([new Uint8Array(1024)], "foto.jpg", { type: "image/jpeg" })] },
      });
    });
    expect(screen.getByText("1025 de 1024")).toBeInTheDocument();
    expect(screen.getByRole("alert")).toHaveTextContent("Com imagem, o texto vira legenda e vai até 1024 caracteres.");
    await waitFor(() => expect(estado.previas.at(-1)).toMatchObject({ com_imagem: true }), { timeout: 2000 });

    continuar();
    expect(titulo("O que a mensagem diz?")).toBeInTheDocument();
    // O erro do passo diz o mesmo motivo: a frase aparece uma vez só, e o campo aponta para ela.
    expect(screen.getAllByText("Com imagem, o texto vira legenda e vai até 1024 caracteres.")).toHaveLength(1);
    expect(screen.getByLabelText("Texto da mensagem")).toHaveAttribute("aria-describedby", "texto-erro");

    fireEvent.change(screen.getByLabelText("Texto da mensagem"), { target: { value: "a".repeat(1024) } });
    expect(screen.getByText("1024 de 1024")).toBeInTheDocument();
    continuar();
    expect(titulo("Quando enviar?")).toBeInTheDocument();
  });

  it("'Uma lista que eu escolho' grava incluir_contatos e esconde o máximo de contatos", async () => {
    render(ligado(<NovaCampanha />));
    passo1();
    expect(screen.getByLabelText("Máximo de contatos nesta campanha")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("radio", { name: "Uma lista que eu escolho" }));
    expect(screen.queryByLabelText("Máximo de contatos nesta campanha")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("checkbox", { name: /Ana Souza/ }));
    expect(screen.getByTestId("contagem-dos-escolhidos")).toHaveTextContent("1 contato escolhido");
    await screen.findByText(pessoasVaoReceber(12), undefined, { timeout: 2000 });
    expect(estado.previas.at(-1)).toMatchObject({ audience_filter: { incluir_contatos: [CONTATO] } });
    continuar();
    passo3();
    continuar();
    fireEvent.click(screen.getByRole("button", { name: "Salvar rascunho" }));
    await waitFor(() => expect(chamadas("POST /api/v1/campaigns")).toHaveLength(1));
    expect(corpoDe(chamadas("POST /api/v1/campaigns")[0]!)).toMatchObject({ audience_filter: { incluir_contatos: [CONTATO] } });
  });

  it("busca de contatos espera 300 ms; 'Carregar mais' pede a página seguinte", async () => {
    estado.temMaisPaginas = true;
    render(ligado(<NovaCampanha />));
    passo1();
    fireEvent.click(screen.getByRole("radio", { name: "Uma lista que eu escolho" }));
    fireEvent.change(screen.getByLabelText("Buscar contato"), { target: { value: "an" } });
    fireEvent.change(screen.getByLabelText("Buscar contato"), { target: { value: "ana" } });
    expect(estado.buscas.at(-1)?.search).toBeUndefined();
    await waitFor(() => expect(estado.buscas.at(-1)?.search).toBe("ana"));
    expect(estado.buscas.some((b) => b.search === "an")).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: "Carregar mais" }));
    expect(estado.proximaPagina).toHaveBeenCalledTimes(1);
  });

  it("trocar de modo com critérios preenchidos pede confirmação; confirmar limpa e avisa", async () => {
    render(ligado(<NovaCampanha />));
    passo1();
    fireEvent.change(screen.getByLabelText("Com alguma destas tags"), { target: { value: "vip" } });
    fireEvent.click(screen.getByRole("radio", { name: "Por etapa do funil" }));
    const confirmar = await screen.findByRole("alertdialog");
    expect(within(confirmar).getByText("Trocar limpa {o_que}. Continuar?".replace("{o_que}", "os critérios por tags"))).toBeInTheDocument();
    fireEvent.click(within(confirmar).getByRole("button", { name: "Cancelar" }));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument());
    expect(screen.getByLabelText("Com alguma destas tags")).toHaveValue("vip");

    fireEvent.click(screen.getByRole("radio", { name: "Por etapa do funil" }));
    fireEvent.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Trocar" }));
    expect(await screen.findByText("Os critérios por tags foram limpos.")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("radio", { name: "Por tags" }));
    expect(screen.getByLabelText("Com alguma destas tags")).toHaveValue("");
  });

  it("setas só movem o foco entre os modos; Enter/clique é que troca", () => {
    render(ligado(<NovaCampanha />));
    passo1();
    const etiquetas = screen.getByRole("radio", { name: "Por tags" });
    const etapa = screen.getByRole("radio", { name: "Por etapa do funil" });
    etiquetas.focus();
    fireEvent.keyDown(etiquetas, { key: "ArrowRight" });
    expect(document.activeElement).toBe(etapa);
    expect(etiquetas).toHaveAttribute("aria-checked", "true");
    expect(etapa).toHaveAttribute("aria-checked", "false");
  });

  it("rascunho com etiquetas e escolhidos à mão abre mostrando os dois, e tira os escolhidos sem apagar as etiquetas", async () => {
    estado.campanha = RASCUNHO;
    render(ligado(<EditarCampanha id="c9" />));
    expect(screen.getByRole("dialog", { name: "Editar campanha" })).toBeInTheDocument();
    irAoPasso("Público");
    expect(screen.getByLabelText("Com alguma destas tags")).toHaveValue("vip");
    expect(screen.getByText("Também há 1 contato escolhido à mão.")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Tirar os escolhidos à mão" }));
    expect(screen.queryByText("Também há 1 contato escolhido à mão.")).not.toBeInTheDocument();
    expect(screen.getByLabelText("Com alguma destas tags")).toHaveValue("vip");
  });

  it("escolhido de uma carga antiga mostra o nome (buscado pelo id)", async () => {
    estado.campanha = { ...RASCUNHO, audience_filter: { incluir_contatos: [ANTIGO], limite: 100 } };
    render(ligado(<EditarCampanha id="c9" />));
    irAoPasso("Público");
    expect(screen.getByRole("radio", { name: "Uma lista que eu escolho" })).toHaveAttribute("aria-checked", "true");
    expect(await screen.findByText("Bruno Lima")).toBeInTheDocument();
    expect(chamadas(`GET /api/v1/contacts/${ANTIGO}`)).toHaveLength(1);
  });
});

describe("assistente: teste para mim", () => {
  it("⭐ o primeiro clique cria o rascunho e testa; o segundo edita (PATCH), sem outro POST", async () => {
    render(ligado(<NovaCampanha />));
    passo1();
    await passo2();
    fireEvent.change(screen.getByLabelText("Texto da mensagem"), { target: { value: "Oi" } });

    fireEvent.click(screen.getByRole("button", { name: "Enviar um teste para mim" }));
    await screen.findByText("Teste enviado para (11) 9••••-1234.");
    expect(estado.ordem).toEqual(["POST /api/v1/campaigns", "POST /api/v1/campaigns/nova/testar"]);

    estado.ordem = [];
    fireEvent.click(screen.getByRole("button", { name: "Enviar um teste para mim" }));
    await waitFor(() => expect(estado.ordem).toContain("POST /api/v1/campaigns/nova/testar"));
    expect(estado.ordem).toEqual(["PATCH /api/v1/campaigns/nova", "POST /api/v1/campaigns/nova/testar"]);
    expect(chamadas("POST /api/v1/campaigns")).toHaveLength(1);
  });

  it("gravação em voo com campos velhos: ao terminar, grava de novo antes de preparar", async () => {
    let soltarPost: () => void = () => {};
    respostas["POST /api/v1/campaigns"] = [
      () => new Promise<Response>((ok) => (soltarPost = () => ok(json({ data: { id: "nova" } }, 201)))),
    ];
    render(ligado(<NovaCampanha />));
    passo1();
    await passo2();
    fireEvent.change(screen.getByLabelText("Texto da mensagem"), { target: { value: "Oi" } });
    fireEvent.click(screen.getByRole("button", { name: "Enviar um teste para mim" }));
    await waitFor(() => expect(chamadas("POST /api/v1/campaigns")).toHaveLength(1));
    // Enquanto o POST não volta, a pessoa muda o texto e vai até o fim.
    fireEvent.change(screen.getByLabelText("Texto da mensagem"), { target: { value: "Oi, texto novo" } });
    continuar();
    continuar();
    fireEvent.click(await screen.findByRole("button", { name: "Preparar e começar" }));
    // Gravando: os passos e os campos ficam desabilitados.
    await waitFor(() => expect(screen.getByLabelText("Nome da campanha")).toBeDisabled());
    await act(async () => soltarPost());
    await waitFor(() => expect(estado.push).toHaveBeenCalledWith("/app/campaigns/nova"));
    const ordem = estado.ordem.filter((c) => !c.endsWith("/testar"));
    expect(ordem).toEqual([
      "POST /api/v1/campaigns",
      "PATCH /api/v1/campaigns/nova",
      "POST /api/v1/campaigns/nova/preparar",
      "POST /api/v1/campaigns/nova/iniciar",
    ]);
    expect(corpoDe(chamadas("PATCH /api/v1/campaigns/nova")[0]!)).toMatchObject({ message_body: "Oi, texto novo" });
  });

  it("a imagem falha no teste: 'A campanha foi salva, mas a imagem não.'", async () => {
    respostas["POST /api/v1/campaigns/nova/media"] = [() => json({ error: { code: "x", message: "x" } }, 500)];
    render(ligado(<NovaCampanha />));
    passo1();
    await passo2();
    fireEvent.change(screen.getByLabelText("Texto da mensagem"), { target: { value: "Oi" } });
    await act(async () => {
      fireEvent.change(screen.getByLabelText(/Escolher imagem/i, { selector: "input" }), {
        target: { files: [new File([new Uint8Array(1024)], "foto.jpg", { type: "image/jpeg" })] },
      });
    });
    fireEvent.click(screen.getByRole("button", { name: "Enviar um teste para mim" }));
    expect(await screen.findByText("A campanha foi salva, mas a imagem não.")).toBeInTheDocument();
    expect(chamadas("POST /api/v1/campaigns/nova/testar")).toHaveLength(0);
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

  it("depois de cada gravação e ação, invalida a campanha, a lista e as métricas", async () => {
    const invalidar = vi.spyOn(qc, "invalidateQueries");
    await ateORevisar();
    fireEvent.click(screen.getByRole("button", { name: "Preparar e começar" }));
    await waitFor(() => expect(estado.push).toHaveBeenCalled());
    const chaves = invalidar.mock.calls.map(([f]) => JSON.stringify((f as { queryKey: unknown }).queryKey));
    expect(chaves).toEqual(
      expect.arrayContaining([
        JSON.stringify(["campanhas"]),
        JSON.stringify(["campanha", "nova"]),
        JSON.stringify(["campanha-metricas", "nova"]),
        JSON.stringify(["campanha-destinatarios", "nova"]),
      ]),
    );
  });

  it("dois cliques em 'Preparar e começar': uma corrente só", async () => {
    await ateORevisar();
    const botao = screen.getByRole("button", { name: "Preparar e começar" });
    act(() => {
      botao.click();
      botao.click();
    });
    await waitFor(() => expect(estado.push).toHaveBeenCalled());
    expect(chamadas("POST /api/v1/campaigns")).toHaveLength(1);
    expect(chamadas("POST /api/v1/campaigns/nova/iniciar")).toHaveLength(1);
  });

  it("com Agendar: 'Preparar e agendar' manda o scheduled_at do horário da empresa", async () => {
    render(ligado(<NovaCampanha />));
    passo1();
    await passo2();
    passo3();
    fireEvent.click(screen.getByRole("radio", { name: "Agendar" }));
    fireEvent.change(screen.getByLabelText("Data"), { target: { value: "2030-01-15" } });
    fireEvent.change(screen.getByLabelText("Hora"), { target: { value: "10:00" } });
    continuar();
    fireEvent.click(await screen.findByRole("button", { name: "Preparar e agendar" }));
    await waitFor(() => expect(estado.push).toHaveBeenCalledWith("/app/campaigns/nova"));
    expect(corpoDe(chamadas("POST /api/v1/campaigns/nova/agendar")[0]!)).toEqual({ scheduled_at: "2030-01-15T13:00:00.000Z" });
    expect(estado.ordem.at(-1)).toBe("POST /api/v1/campaigns/nova/agendar");
    // Outro ano: a data leva o ano.
    expect(estado.toast).toHaveBeenCalledWith("Campanha agendada para 15/01/2030 às 10:00.");
  });

  it("erro do servidor: a faixa aparece, o assistente fica aberto e 'Tentar de novo' segue de onde parou", async () => {
    respostas["POST /api/v1/campaigns/nova/iniciar"] = [
      () => json({ error: { code: "teste_falhou", message: "O número está desconectado." } }, 422),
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

  it("⭐ depois de preparada, mudar conteúdo ou público é impossível; o primário vira 'Começar agora'", async () => {
    respostas["POST /api/v1/campaigns/nova/iniciar"] = [
      () => json({ error: { code: "numero_desconectado", message: "O número está desconectado." } }, 422),
    ];
    await ateORevisar();
    fireEvent.click(screen.getByRole("button", { name: "Preparar e começar" }));
    await screen.findByRole("alert");

    expect(
      screen.getAllByText("A campanha já foi preparada. Para mudar o conteúdo ou o público, cancele-a no detalhe e crie outra.")
        .length,
    ).toBeGreaterThan(0);
    const passos = within(screen.getByRole("list", { name: "Passos da campanha" })).getAllByRole("button");
    expect(passos[0]).toBeDisabled();
    expect(passos[1]).toBeDisabled();
    expect(passos[2]).toBeDisabled();
    expect(passos[3]).toBeEnabled();
    for (const item of ["Nome", "Público", "Mensagem"]) {
      expect(screen.getByRole("button", { name: "Alterar {item}".replace("{item}", item) })).toBeDisabled();
    }
    expect(screen.getByRole("button", { name: "Alterar {item}".replace("{item}", "Quando") })).toBeEnabled();
    expect(screen.getByLabelText("Nome da campanha")).toBeDisabled();
    expect(screen.getByLabelText("Texto da mensagem")).toBeDisabled();
    expect(screen.getByLabelText("Com alguma destas tags")).toBeDisabled();
    expect(screen.queryByRole("button", { name: "Salvar rascunho" })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Ir ao detalhe" }));
    expect(estado.push).toHaveBeenCalledWith("/app/campaigns/nova");
    expect(screen.getByRole("button", { name: "Começar agora" })).toBeInTheDocument();
  });

  it("depois de preparada, ritmo alterado vai por PATCH (só o ritmo) antes do iniciar; o teste não faz PATCH", async () => {
    respostas["POST /api/v1/campaigns/nova/iniciar"] = [() => json({ error: { code: "x", message: "Falhou." } }, 422)];
    await ateORevisar();
    fireEvent.click(screen.getByRole("button", { name: "Preparar e começar" }));
    await screen.findByRole("alert");

    // O teste para mim, já preparada (passo 3, só leitura): testa o que está salvo, sem PATCH.
    fireEvent.click(screen.getByRole("button", { name: "Voltar" }));
    fireEvent.click(screen.getByRole("button", { name: "Voltar" }));
    expect(titulo("O que a mensagem diz?")).toBeInTheDocument();
    estado.ordem = [];
    fireEvent.click(screen.getByRole("button", { name: "Enviar um teste para mim" }));
    await waitFor(() => expect(estado.ordem).toEqual(["POST /api/v1/campaigns/nova/testar"]));

    continuar();
    expect(titulo("Quando enviar?")).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("Máximo por dia"), { target: { value: "50" } });
    continuar();
    estado.ordem = [];
    fireEvent.click(await screen.findByRole("button", { name: "Começar agora" }));
    await waitFor(() => expect(estado.push).toHaveBeenCalledWith("/app/campaigns/nova"));
    expect(estado.ordem).toEqual(["PATCH /api/v1/campaigns/nova", "POST /api/v1/campaigns/nova/iniciar"]);
    const patch = corpoDe(chamadas("PATCH /api/v1/campaigns/nova")[0]!);
    expect(patch.teto_diario).toBe(50);
    for (const k of ["name", "message_body", "audience_filter", "base_legal"]) expect(patch).not.toHaveProperty(k);
  });

  it("resposta perdida no preparar: relê a campanha e, se já está pronta, só inicia", async () => {
    respostas["POST /api/v1/campaigns/nova/preparar"] = [() => Promise.reject(new TypeError("Failed to fetch"))];
    statusNoServidor = "ready";
    await ateORevisar();
    fireEvent.click(screen.getByRole("button", { name: "Preparar e começar" }));
    await waitFor(() => expect(estado.push).toHaveBeenCalledWith("/app/campaigns/nova"));
    expect(estado.ordem).toEqual([
      "POST /api/v1/campaigns",
      "POST /api/v1/campaigns/nova/preparar",
      "GET /api/v1/campaigns/nova",
      "POST /api/v1/campaigns/nova/iniciar",
    ]);
  });

  it("409 no iniciar sobre campanha que já está correndo: conta como sucesso", async () => {
    respostas["POST /api/v1/campaigns/nova/iniciar"] = [
      () => json({ error: { code: "campanha_nao_editavel", message: "Já está correndo." } }, 409),
    ];
    statusNoServidor = "running";
    await ateORevisar();
    fireEvent.click(screen.getByRole("button", { name: "Preparar e começar" }));
    await waitFor(() => expect(estado.push).toHaveBeenCalledWith("/app/campaigns/nova"));
    expect(estado.ordem.slice(-2)).toEqual(["POST /api/v1/campaigns/nova/iniciar", "GET /api/v1/campaigns/nova"]);
  });

  it("409 no PATCH sobre rascunho que voltou draft: grava de novo e segue", async () => {
    respostas["PATCH /api/v1/campaigns/nova"] = [
      () => json({ error: { code: "idempotency_in_progress", message: "x" } }, 409),
    ];
    render(ligado(<NovaCampanha />));
    passo1();
    await passo2();
    fireEvent.change(screen.getByLabelText("Texto da mensagem"), { target: { value: "Oi" } });
    fireEvent.click(screen.getByRole("button", { name: "Enviar um teste para mim" }));
    await screen.findByText("Teste enviado para (11) 9••••-1234.");
    continuar();
    continuar();
    estado.ordem = [];
    fireEvent.click(await screen.findByRole("button", { name: "Preparar e começar" }));
    await waitFor(() => expect(estado.push).toHaveBeenCalledWith("/app/campaigns/nova"));
    expect(estado.ordem).toEqual([
      "PATCH /api/v1/campaigns/nova",
      "GET /api/v1/campaigns/nova",
      "PATCH /api/v1/campaigns/nova",
      "POST /api/v1/campaigns/nova/preparar",
      "POST /api/v1/campaigns/nova/iniciar",
    ]);
  });

  it("POST sem resposta: repete com a MESMA Idempotency-Key e o mesmo corpo (não cria duas)", async () => {
    respostas["POST /api/v1/campaigns"] = [() => Promise.reject(new TypeError("Failed to fetch"))];
    await ateORevisar();
    fireEvent.click(screen.getByRole("button", { name: "Preparar e começar" }));
    await waitFor(() => expect(estado.push).toHaveBeenCalledWith("/app/campaigns/nova"));
    const posts = chamadas("POST /api/v1/campaigns");
    expect(posts).toHaveLength(2);
    expect(cabecalhos(posts[0]!)["Idempotency-Key"]).toBeTruthy();
    expect(cabecalhos(posts[1]!)["Idempotency-Key"]).toBe(cabecalhos(posts[0]!)["Idempotency-Key"]);
    expect(corpoDe(posts[1]!)).toEqual(corpoDe(posts[0]!));
  });

  it("504 no POST: repete com a MESMA Idempotency-Key (o servidor pode ter criado)", async () => {
    respostas["POST /api/v1/campaigns"] = [() => json({ error: { code: "gateway_timeout", message: "Prazo." } }, 504)];
    await ateORevisar();
    fireEvent.click(screen.getByRole("button", { name: "Preparar e começar" }));
    await waitFor(() => expect(estado.push).toHaveBeenCalledWith("/app/campaigns/nova"));
    const posts = chamadas("POST /api/v1/campaigns");
    expect(posts).toHaveLength(2);
    expect(cabecalhos(posts[1]!)["Idempotency-Key"]).toBe(cabecalhos(posts[0]!)["Idempotency-Key"]);
  });

  it("504 no iniciar sobre campanha que já está correndo: relê e conta como sucesso", async () => {
    respostas["POST /api/v1/campaigns/nova/iniciar"] = [() => json({ error: { code: "gateway_timeout", message: "Prazo." } }, 504)];
    statusNoServidor = "running";
    await ateORevisar();
    fireEvent.click(screen.getByRole("button", { name: "Preparar e começar" }));
    await waitFor(() => expect(estado.push).toHaveBeenCalledWith("/app/campaigns/nova"));
    expect(estado.ordem.slice(-2)).toEqual(["POST /api/v1/campaigns/nova/iniciar", "GET /api/v1/campaigns/nova"]);
  });

  it("POST recusado (422): a próxima tentativa usa outra chave", async () => {
    respostas["POST /api/v1/campaigns"] = [() => json({ error: { code: "validation_failed", message: "Recusado." } }, 422)];
    await ateORevisar();
    fireEvent.click(screen.getByRole("button", { name: "Preparar e começar" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Recusado.");
    fireEvent.click(screen.getByRole("button", { name: "Tentar de novo" }));
    await waitFor(() => expect(estado.push).toHaveBeenCalled());
    const posts = chamadas("POST /api/v1/campaigns");
    expect(cabecalhos(posts[1]!)["Idempotency-Key"]).not.toBe(cabecalhos(posts[0]!)["Idempotency-Key"]);
  });

  it("imagem na criação: POST → mídia → PATCH; se a mídia falha, 'Tentar de novo' sobe de novo sem outro POST", async () => {
    const SUBIDA = { storage_path: "org/campanhas/nova/x.jpg", mime: "image/jpeg", filename: "foto.jpg", size_bytes: 1024 };
    respostas["POST /api/v1/campaigns/nova/media"] = [
      () => json({ error: { code: "x", message: "x" } }, 500),
      () => json({ data: SUBIDA }, 201),
    ];
    render(ligado(<NovaCampanha />));
    passo1();
    await passo2();
    fireEvent.change(screen.getByLabelText("Texto da mensagem"), { target: { value: "Oi" } });
    await act(async () => {
      fireEvent.change(screen.getByLabelText(/Escolher imagem/i, { selector: "input" }), {
        target: { files: [new File([new Uint8Array(1024)], "foto.jpg", { type: "image/jpeg" })] },
      });
    });
    continuar();
    continuar();
    fireEvent.click(await screen.findByRole("button", { name: "Preparar e começar" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("A campanha foi salva, mas a imagem não.");
    expect(estado.ordem).toEqual(["POST /api/v1/campaigns", "POST /api/v1/campaigns/nova/media"]);

    estado.ordem = [];
    fireEvent.click(screen.getByRole("button", { name: "Tentar de novo" }));
    await waitFor(() => expect(estado.push).toHaveBeenCalledWith("/app/campaigns/nova"));
    expect(estado.ordem).toEqual([
      "PATCH /api/v1/campaigns/nova",
      "POST /api/v1/campaigns/nova/media",
      "PATCH /api/v1/campaigns/nova",
      "POST /api/v1/campaigns/nova/preparar",
      "POST /api/v1/campaigns/nova/iniciar",
    ]);
    expect(corpoDe(chamadas("PATCH /api/v1/campaigns/nova").at(-1)!)).toMatchObject({
      media_storage_path: SUBIDA.storage_path,
    });
  });
});

describe("assistente: edição com a chave ligada", () => {
  it("edita o rascunho por PATCH; 'Salvar rascunho' só pede o mínimo (sem texto, sem data)", async () => {
    estado.campanha = RASCUNHO;
    render(ligado(<EditarCampanha id="c9" />));
    expect(screen.getByRole("dialog", { name: "Editar campanha" })).toBeInTheDocument();
    irAoPasso("Quando");
    fireEvent.click(screen.getByRole("radio", { name: "Agendar" })); // sem data nem horário
    irAoPasso("Revisar");
    fireEvent.click(screen.getByRole("button", { name: "Salvar rascunho" }));
    await waitFor(() => expect(estado.push).toHaveBeenCalledWith("/app/campaigns/c9"));
    expect(estado.ordem).toEqual(["PATCH /api/v1/campaigns/c9"]);
    expect(chamadas("POST /api/v1/campaigns")).toHaveLength(0);
  });

  it("'Preparar e começar' sem texto leva ao passo da mensagem", async () => {
    estado.campanha = RASCUNHO;
    render(ligado(<EditarCampanha id="c9" />));
    irAoPasso("Revisar");
    fireEvent.click(screen.getByRole("button", { name: "Preparar e começar" }));
    expect(titulo("O que a mensagem diz?")).toBeInTheDocument();
    expect(screen.getByText("Escreva a mensagem.")).toBeInTheDocument();
    expect(fetchMock.mock.calls.filter(([, i]) => (i as RequestInit | undefined)?.method === "PATCH")).toHaveLength(0);
  });

  it("número oficial: o PATCH leva o modelo (sem texto livre) e a corrente segue", async () => {
    estado.provider = OFICIAL;
    estado.modelos = {
      modo: "template",
      modelos: [
        {
          name: "promo_sem",
          language: "pt_BR",
          status: "APPROVED",
          category: "MARKETING",
          aprovado: true,
          parameter_format: null,
          components: [{ type: "BODY", text: "Bom dia, temos novidade" }],
          saved_values: {},
          variaveis: [],
        },
      ],
    };
    estado.campanha = {
      ...RASCUNHO,
      message_body: null,
      message_mode: "template",
      provider_template_name: "promo_sem",
      provider_template_language: "pt_BR",
      provider_template_variables: {},
      audience_filter: { com_alguma_tag: ["vip"], limite: 100 },
    };
    render(ligado(<EditarCampanha id="c9" />));
    irAoPasso("Revisar");
    await waitFor(() => expect(screen.getByRole("button", { name: "Preparar e começar" })).toBeEnabled());
    fireEvent.click(screen.getByRole("button", { name: "Preparar e começar" }));
    await waitFor(() => expect(estado.push).toHaveBeenCalledWith("/app/campaigns/c9"));
    const patch = corpoDe(chamadas("PATCH /api/v1/campaigns/c9")[0]!);
    expect(patch).toMatchObject({ message_mode: "template", provider_template_name: "promo_sem" });
    expect(patch).not.toHaveProperty("message_body");
    expect(estado.ordem.slice(-2)).toEqual(["POST /api/v1/campaigns/c9/preparar", "POST /api/v1/campaigns/c9/iniciar"]);
  });
});

describe("assistente: sair", () => {
  it("com algo preenchido, pede confirmação antes de sair", async () => {
    render(ligado(<NovaCampanha />));
    fireEvent.change(screen.getByLabelText("Nome da campanha"), { target: { value: "Promo" } });
    fireEvent.click(screen.getByRole("button", { name: "Cancelar" }));
    const confirmar = await screen.findByRole("alertdialog");
    expect(within(confirmar).getByText("Sair sem salvar?")).toBeInTheDocument();
    expect(within(confirmar).getByText("O que você preencheu nesta campanha será perdido.")).toBeInTheDocument();
    expect(estado.push).not.toHaveBeenCalled();
    await act(async () => {
      fireEvent.click(within(confirmar).getByRole("button", { name: "Sair sem salvar" }));
    });
    expect(estado.push).toHaveBeenCalledWith("/app/campaigns");
  });

  it("Esc com algo preenchido também pede confirmação", async () => {
    render(ligado(<NovaCampanha />));
    fireEvent.change(screen.getByLabelText("Nome da campanha"), { target: { value: "Promo" } });
    fireEvent.keyDown(screen.getByRole("dialog", { name: "Nova campanha" }), { key: "Escape" });
    expect(await screen.findByRole("alertdialog")).toBeInTheDocument();
    expect(estado.push).not.toHaveBeenCalled();
  });

  it("sem nada preenchido, fecha direto", () => {
    render(ligado(<NovaCampanha />));
    fireEvent.click(screen.getByRole("button", { name: "Cancelar" }));
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
    expect(estado.push).toHaveBeenCalledWith("/app/campaigns");
  });

  it("depois de salvo: só pergunta se mudou algo desde o último salvamento, com o texto certo", async () => {
    render(ligado(<NovaCampanha />));
    passo1();
    await passo2();
    fireEvent.change(screen.getByLabelText("Texto da mensagem"), { target: { value: "Oi" } });
    fireEvent.click(screen.getByRole("button", { name: "Enviar um teste para mim" }));
    await screen.findByText("Teste enviado para (11) 9••••-1234.");
    fireEvent.change(screen.getByLabelText("Texto da mensagem"), { target: { value: "Oi de novo" } });
    fireEvent.keyDown(screen.getByRole("dialog", { name: "Nova campanha" }), { key: "Escape" });
    const confirmar = await screen.findByRole("alertdialog");
    expect(within(confirmar).getByText("As mudanças desde o último salvamento serão perdidas.")).toBeInTheDocument();
  });

  it("com mudança não salva, fechar a aba avisa e um link interno pede confirmação", async () => {
    render(ligado(<NovaCampanha />));
    passo1();
    const evento = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(evento);
    expect(evento.defaultPrevented).toBe(true);

    await passo2();
    passo3();
    const confirmar = vi.spyOn(window, "confirm").mockReturnValue(false);
    const link = screen.getByRole("link", { name: "Conexões › Proteção de envio" });
    const clique = new MouseEvent("click", { bubbles: true, cancelable: true, button: 0 });
    link.dispatchEvent(clique);
    expect(confirmar).toHaveBeenCalledWith("Há alterações não salvas nesta campanha. Sair mesmo assim?");
    expect(clique.defaultPrevented).toBe(true);
    confirmar.mockRestore();
  });
});
