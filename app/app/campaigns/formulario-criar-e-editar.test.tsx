// app/app/campaigns/formulario-criar-e-editar.test.tsx
/**
 * CRIAR E EDITAR SÃO A MESMA TELA (patch 2.10.2).
 *
 * Na 2.10.0 as duas divergiram: a edição não mostrava o ritmo, perdia os
 * filtros de funil e etapa do público e a criação não tinha imagem. Aqui se
 * mede o que a pessoa vê e o que sai para a API — a rede é o único dublê
 * (`fetch`), o formulário e o fluxo de salvar são os de verdade.
 */
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  modoDeCampanhaDoCanal,
  PROVIDER_EM_QUE_O_NUMERO_E_A_CONEXAO,
  PROVIDERS_DE_TELEFONE,
} from "@/lib/channels/capabilities";

import { EditarCampanha } from "./[id]/edit/_client";
import { NovaCampanha } from "./new/_client";

const CANAL = "55555555-5555-4555-8555-555555555555";
const FUNIL = "66666666-6666-4666-8666-666666666666";
const ETAPA = "77777777-7777-4777-8777-777777777777";
const CANAL_OFICIAL = "99999999-9999-4999-8999-999999999999";
const OFICIAL = PROVIDERS_DE_TELEFONE.find((p) => modoDeCampanhaDoCanal(p) === "template")!;

const estado = vi.hoisted(() => ({
  push: vi.fn(),
  replace: vi.fn(),
  ordem: [] as string[],
  criar: vi.fn(),
  editar: vi.fn(),
  campanha: null as Record<string, unknown> | null,
  comOficial: false,
  previa: vi.fn(),
}));

/** Um modelo aprovado sem variáveis, para o número oficial da troca de tipo. */
const MODELO = vi.hoisted(() => ({
  name: "promo_sem",
  language: "pt_BR",
  status: "APPROVED",
  category: "MARKETING",
  aprovado: true,
  parameter_format: null,
  components: [{ type: "BODY", text: "Bom dia" }],
  saved_values: {},
  variaveis: [],
}));

const CAMPANHA = {
  id: "c1",
  name: "Reativação",
  status: "draft",
  channel_session_id: "55555555-5555-4555-8555-555555555555",
  channel_session_ids: [],
  base_legal: "consent",
  lia_ref: null,
  audience_filter: {
    com_alguma_tag: ["vip"],
    funis: ["66666666-6666-4666-8666-666666666666"],
    etapas: ["77777777-7777-4777-8777-777777777777"],
    limite: 100,
  },
  message_body: "Oi {{primeiro_nome}}",
  message_mode: "text",
  pipeline_id: null,
  stage_id: null,
  agent_id: null,
  intervalo_segundos: 120,
  intervalo_variacao_segundos: 60,
  janela_inicio_hora: 8,
  janela_fim_hora: 20,
  teto_diario: 50,
  teto_horario: null,
  velocidade: "gradual",
  media_storage_path: null,
};

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: estado.push, replace: estado.replace }) }));
vi.mock("@/hooks/i18n/useT", () => ({ useT: () => (chave: string) => chave }));
vi.mock("@/hooks/campanhas/useCampanhas", () => ({
  useCriarCampanha: () => ({ mutateAsync: estado.criar, isPending: false }),
  useCampanha: () => ({ data: estado.campanha ?? CAMPANHA, isLoading: false }),
  useEditarCampanha: () => ({ mutateAsync: estado.editar, isPending: false }),
  usePreviaDaAudiencia: () => ({ isPending: false, mutate: estado.previa, data: undefined }),
  // Número por QR: texto livre, imagem com legenda. O oficial manda modelo.
  useModelosDaCampanha: (canal: string) => ({
    data: canal === CANAL_OFICIAL ? { modo: "template", modelos: [MODELO] } : { modo: "text", modelos: [] },
    isLoading: false,
    isFetching: false,
    refetch: vi.fn(),
  }),
}));
vi.mock("@/hooks/channels/useChannelSessions", () => ({
  useChannelSessions: () => ({
    data: [
      { id: CANAL, provider: PROVIDER_EM_QUE_O_NUMERO_E_A_CONEXAO, display_name: "Número QR" },
      ...(estado.comOficial ? [{ id: CANAL_OFICIAL, provider: OFICIAL, display_name: "Número oficial" }] : []),
    ],
    isLoading: false,
  }),
  channelLabel: (c: { display_name?: string | null }) => c.display_name ?? "Número sem nome",
}));
vi.mock("@/hooks/campanhas/useDestinoDaCampanha", () => ({
  useFunis: () => ({ data: [{ id: FUNIL, name: "Vendas" }], isLoading: false }),
  useEtapas: () => ({ data: [{ id: ETAPA, name: "Proposta", is_won: false, is_lost: false }], isLoading: false }),
  useAgentesPublicados: () => ({ data: [], isLoading: false }),
}));

const fetchMock = vi.fn();
const json = (corpo: unknown, status = 200) =>
  new Response(JSON.stringify(corpo), { status, headers: { "Content-Type": "application/json" } });

/** `URL` com os dois estáticos de blob que o jsdom não tem — sem mexer no global de verdade. */
class URLComBlob extends URL {
  static createObjectURL = vi.fn(() => "blob:previa");
  static revokeObjectURL = vi.fn();
}

beforeEach(() => {
  estado.push.mockReset();
  estado.replace.mockReset();
  estado.campanha = null;
  estado.comOficial = false;
  estado.ordem = [];
  estado.criar.mockReset().mockImplementation(async () => {
    estado.ordem.push("cria");
    return { id: "nova" };
  });
  estado.editar.mockReset().mockResolvedValue({ id: "c1" });
  fetchMock.mockReset();
  vi.stubGlobal("fetch", fetchMock);
  vi.stubGlobal("URL", URLComBlob);
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const SECOES = [
  "secao-por-onde-enviar",
  "secao-informacoes",
  "secao-publico",
  "secao-mensagem",
  "secao-quem-responder",
  "secao-ritmo",
];

function secoesNaTela(): string[] {
  return Array.from(document.querySelectorAll('[data-testid^="secao-"]')).map(
    (el) => el.getAttribute("data-testid") ?? "",
  );
}

describe("a mesma estrutura nas duas telas", () => {
  it("⭐ criar e editar têm as mesmas seções, na mesma ordem, com os botões no fim", () => {
    const { unmount } = render(<NovaCampanha />);
    expect(secoesNaTela()).toEqual(SECOES);
    unmount();

    render(<EditarCampanha id="c1" />);
    expect(secoesNaTela()).toEqual(SECOES);
    const acoes = screen.getByTestId("acoes-da-campanha");
    const ultimaSecao = screen.getByTestId("secao-ritmo");
    expect(ultimaSecao.compareDocumentPosition(acoes) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("a criação tem o campo Imagem na seção Mensagem", () => {
    render(<NovaCampanha />);
    const mensagem = screen.getByTestId("secao-mensagem");
    expect(within(mensagem).getByText("Imagem (opcional)")).toBeInTheDocument();
    expect(within(mensagem).getByText("O texto da mensagem vai como legenda da imagem.")).toBeInTheDocument();
  });
});

describe("edição: ritmo e público como na criação", () => {
  const salvar = () => screen.getByRole("button", { name: "Salvar alterações" });

  it("⭐ o ritmo salvo aparece preenchido e vai no PATCH; o filtro de funil e etapa não se perde", async () => {
    render(<EditarCampanha id="c1" />);
    const ritmo = screen.getByTestId("secao-ritmo");
    expect(within(ritmo).getByLabelText("Intervalo mínimo, em minutos")).toHaveValue(2);
    expect(within(ritmo).getByLabelText("Intervalo máximo, em minutos")).toHaveValue(3);
    expect(within(ritmo).getByLabelText("Enviar só a partir das (hora)")).toHaveValue(8);
    expect(screen.getByLabelText("Com negócio no funil")).toHaveValue(FUNIL);

    fireEvent.change(within(ritmo).getByLabelText("Parar de enviar às (hora)"), { target: { value: "18" } });
    fireEvent.change(within(ritmo).getByLabelText("Intervalo máximo, em minutos"), { target: { value: "5" } });
    fireEvent.click(salvar());

    await waitFor(() => expect(estado.editar).toHaveBeenCalledTimes(1));
    expect(estado.editar).toHaveBeenCalledWith(
      expect.objectContaining({
        intervalo_segundos: 120,
        intervalo_variacao_segundos: 180,
        janela_inicio_hora: 8,
        janela_fim_hora: 18,
        teto_diario: 50,
        velocidade: "gradual",
        audience_filter: expect.objectContaining({ funis: [FUNIL], etapas: [ETAPA], com_alguma_tag: ["vip"] }),
      }),
    );
    // Sem mexer na imagem, o PATCH não fala de imagem.
    expect(estado.editar.mock.calls[0]![0]).not.toHaveProperty("media_storage_path");
    await waitFor(() => expect(estado.push).toHaveBeenCalledWith("/app/campaigns/c1"));
  });

  it("⭐ com imagem salva, o texto é legenda: contador de 1024, mensagem acima do teto e Salvar travado (D-251)", async () => {
    estado.campanha = {
      ...CAMPANHA,
      message_body: "a".repeat(1025),
      media_storage_path: "org/campanhas/c1/x.jpg",
      media_mime: "image/jpeg",
      media_filename: "x.jpg",
      media_size_bytes: 10,
    };
    // A miniatura da imagem salva é pedida ao servidor; aqui só não pode quebrar.
    fetchMock.mockImplementation(async () => json({ data: { url: "https://exemplo/x.jpg" } }));
    render(<EditarCampanha id="c1" />);
    const mensagem = screen.getByTestId("secao-mensagem");
    expect(within(mensagem).getByText("1025 de 1024")).toBeInTheDocument();
    expect(within(mensagem).getByRole("alert")).toHaveTextContent(
      "Com imagem, o texto vira legenda e vai até 1024 caracteres.",
    );
    expect(within(mensagem).getByLabelText("Texto da mensagem")).toHaveAttribute("aria-invalid", "true");
    // Sem `maxLength`: o texto colado não é cortado em silêncio.
    expect(within(mensagem).getByLabelText("Texto da mensagem")).not.toHaveAttribute("maxLength");
    // Com uma mudança feita, o que trava o Salvar é só a legenda.
    fireEvent.change(screen.getByLabelText("Nome da campanha"), { target: { value: "Reativação 2" } });
    expect(salvar()).toBeDisabled();

    fireEvent.change(within(mensagem).getByLabelText("Texto da mensagem"), { target: { value: "a".repeat(1024) } });
    expect(within(mensagem).getByText("1024 de 1024")).toBeInTheDocument();
    expect(within(mensagem).queryByRole("alert")).toBeNull();
    expect(salvar()).not.toBeDisabled();
  });

  it("⭐ com balões salvos, o contador mede só o 1º balão, e a prévia leva com_imagem e dividir (D-251)", async () => {
    estado.previa.mockReset();
    estado.campanha = {
      ...CAMPANHA,
      message_body: `Oi!\n\n${"a".repeat(1500)}`,
      split_messages: true,
      media_storage_path: "org/campanhas/c1/x.jpg",
      media_mime: "image/jpeg",
      media_filename: "x.jpg",
      media_size_bytes: 10,
    };
    fetchMock.mockImplementation(async () => json({ data: { url: "https://exemplo/x.jpg" } }));
    render(<EditarCampanha id="c1" />);
    const mensagem = screen.getByTestId("secao-mensagem");
    expect(within(mensagem).getByText("3 de 1024")).toBeInTheDocument();
    expect(within(mensagem).queryByRole("alert")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Ver quantas pessoas" }));
    expect(estado.previa).toHaveBeenCalledWith(expect.objectContaining({ com_imagem: true, dividir: true }));
  });

  it("sem imagem, não há contador nem teto de legenda", () => {
    estado.campanha = { ...CAMPANHA, message_body: "a".repeat(2000) };
    render(<EditarCampanha id="c1" />);
    const mensagem = screen.getByTestId("secao-mensagem");
    expect(within(mensagem).queryByText(/de 1024$/)).toBeNull();
    expect(within(mensagem).queryByText("Com imagem, o texto vira legenda e vai até 1024 caracteres.")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Ver quantas pessoas" }));
    expect(estado.previa.mock.calls.at(-1)?.[0]).not.toHaveProperty("com_imagem");
  });

  it("vindo da criação com a imagem que falhou, a edição mostra o aviso", () => {
    render(<EditarCampanha id="c1" erroDaImagem />);
    expect(screen.getByRole("alert")).toHaveTextContent("a imagem não foi salva");
  });
});

describe("criação com imagem: cria, sobe e liga — nessa ordem", () => {
  const jpg = () => new File([new Uint8Array(1024)], "foto.jpg", { type: "image/jpeg" });
  const SUBIDA = {
    storage_path: "org/campanhas/nova/x.jpg",
    mime: "image/jpeg",
    filename: "foto.jpg",
    size_bytes: 1024,
  };

  async function preencherComImagem() {
    render(<NovaCampanha />);
    fireEvent.change(screen.getByLabelText("Nome da campanha"), { target: { value: "Promo" } });
    fireEvent.change(screen.getByLabelText("Enviar pelo número"), { target: { value: CANAL } });
    fireEvent.change(screen.getByLabelText("Texto da mensagem"), { target: { value: "Oi {{nome}}" } });
    fireEvent.change(screen.getByLabelText("Com alguma destas etiquetas"), { target: { value: "vip" } });
    await act(async () => {
      fireEvent.change(screen.getByLabelText(/Escolher imagem/i, { selector: "input" }), {
        target: { files: [jpg()] },
      });
    });
  }

  function registrarRede(media: () => Response) {
    fetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
      const metodo = init?.method ?? "GET";
      estado.ordem.push(`${metodo} ${url}`);
      if (metodo === "POST" && url.endsWith("/media")) return media();
      if (metodo === "PATCH") return json({ data: { id: "nova" } });
      return json({}, 404);
    });
  }

  it("⭐ escolher a imagem não sobe nada; salvar faz POST cria → POST media → PATCH media", async () => {
    registrarRede(() => json({ data: SUBIDA }, 201));
    await preencherComImagem();
    // Antes de salvar: miniatura local e nenhuma chamada de rede.
    expect(fetchMock).not.toHaveBeenCalled();
    expect(screen.getByTestId("previa-imagem")).toHaveAttribute("src", "blob:previa");

    fireEvent.click(screen.getByRole("button", { name: "Salvar rascunho" }));
    await waitFor(() => expect(estado.push).toHaveBeenCalledWith("/app/campaigns/nova"));
    expect(estado.ordem).toEqual(["cria", "POST /api/v1/campaigns/nova/media", "PATCH /api/v1/campaigns/nova"]);
    const patch = fetchMock.mock.calls.find(([, init]) => (init as RequestInit | undefined)?.method === "PATCH");
    expect(JSON.parse(String((patch![1] as RequestInit).body))).toEqual({
      media_storage_path: SUBIDA.storage_path,
      media_mime: SUBIDA.mime,
      media_filename: SUBIDA.filename,
      media_size_bytes: SUBIDA.size_bytes,
    });
  });

  it("⭐ upload falhou depois de criar: a campanha não se perde — vai para a edição com o erro", async () => {
    registrarRede(() => json({ error: { code: "internal_error", message: "x" } }, 500));
    await preencherComImagem();
    fireEvent.click(screen.getByRole("button", { name: "Salvar rascunho" }));
    await waitFor(() => expect(estado.push).toHaveBeenCalledWith("/app/campaigns/nova/edit?erro_imagem=1"));
    expect(estado.ordem).toEqual(["cria", "POST /api/v1/campaigns/nova/media"]);
  });
});

describe("alteração não salva", () => {
  const disparar = () => {
    const evento = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(evento);
    return evento.defaultPrevented;
  };

  it("⭐ sem mudança: Cancelar sai direto e o navegador não avisa", () => {
    render(<EditarCampanha id="c1" />);
    expect(disparar()).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: "Cancelar" }));
    expect(estado.push).toHaveBeenCalledWith("/app/campaigns/c1");
  });

  it("⭐ com mudança: o navegador avisa ao sair e o Cancelar pede confirmação", async () => {
    render(<EditarCampanha id="c1" />);
    fireEvent.change(screen.getByLabelText("Nome da campanha"), { target: { value: "Outro nome" } });
    expect(disparar()).toBe(true);

    fireEvent.click(screen.getByRole("button", { name: "Cancelar" }));
    expect(await screen.findByText("Sair sem salvar?")).toBeInTheDocument();
    expect(estado.push).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "Sair sem salvar" }));
    expect(estado.push).toHaveBeenCalledWith("/app/campaigns/c1");
  });

  it("escolher uma imagem na criação também conta como mudança", async () => {
    render(<NovaCampanha />);
    expect(disparar()).toBe(false);
    await act(async () => {
      fireEvent.change(screen.getByLabelText(/Escolher imagem/i, { selector: "input" }), {
        target: { files: [new File([new Uint8Array(10)], "a.png", { type: "image/png" })] },
      });
    });
    expect(disparar()).toBe(true);
  });
});

describe("revisão 2.10.2", () => {
  const salvarEdicao = () => screen.getByRole("button", { name: "Salvar alterações" });

  it("⭐ troca QR → oficial com intervalo salvo: confirmar limpa, e o PATCH leva null e 0", async () => {
    estado.comOficial = true;
    render(<EditarCampanha id="c1" />);
    fireEvent.click(screen.getByRole("radio", { name: /^API Oficial/ }));
    fireEvent.click(await screen.findByRole("button", { name: "Trocar e limpar" }));
    // Um número oficial só: já fica escolhido; falta o modelo.
    expect(screen.getByLabelText("Enviar pelo número")).toHaveValue(CANAL_OFICIAL);
    fireEvent.change(screen.getByLabelText("Modelo aprovado"), { target: { value: "promo_sem|pt_BR" } });
    fireEvent.click(salvarEdicao());
    await waitFor(() => expect(estado.editar).toHaveBeenCalledTimes(1));
    expect(estado.editar.mock.calls[0]![0]).toMatchObject({
      channel_session_id: CANAL_OFICIAL,
      message_mode: "template",
      intervalo_segundos: null,
      intervalo_variacao_segundos: 0,
    });
  });

  it("⭐ o filtro salvo volta inteiro: chaves que a tela não mostra e o 2º funil/etapa", async () => {
    const F2 = "66666666-6666-4666-8666-000000000002";
    const E2 = "77777777-7777-4777-8777-000000000002";
    const filtro = {
      com_todas_tags: ["cliente"],
      com_alguma_tag: ["vip"],
      sem_tags: ["frio"],
      funis: [FUNIL, F2],
      etapas: [ETAPA, E2],
      responsaveis: ["11111111-1111-4111-8111-111111111111"],
      situacoes_do_negocio: ["open"],
      sem_interacao_ha_dias: 30,
      com_interacao_ha_dias: null,
      cadastrado_de: "2026-01-01T00:00:00.000Z",
      cadastrado_ate: null,
      origens: ["site"],
      incluir_contatos: ["22222222-2222-4222-8222-222222222222"],
      excluir_contatos: ["33333333-3333-4333-8333-333333333333"],
      limite: 200,
    };
    estado.campanha = { ...CAMPANHA, audience_filter: filtro };
    render(<EditarCampanha id="c1" />);
    fireEvent.click(salvarEdicao());
    await waitFor(() => expect(estado.editar).toHaveBeenCalledTimes(1));
    expect((estado.editar.mock.calls[0]![0] as { audience_filter: unknown }).audience_filter).toEqual(filtro);
  });

  it("critério só em chave que a tela não mostra (responsáveis) ainda conta: Salvar habilitado", () => {
    estado.campanha = {
      ...CAMPANHA,
      audience_filter: { responsaveis: ["11111111-1111-4111-8111-111111111111"], limite: 100 },
    };
    render(<EditarCampanha id="c1" />);
    expect(salvarEdicao()).toBeEnabled();
  });

  it("⭐ link interno com alteração não salva pede confirmação; recusar cancela a navegação", () => {
    const confirmar = vi.spyOn(window, "confirm");
    const link = document.createElement("a");
    link.href = "/app/inbox";
    link.textContent = "Inbox";
    document.body.appendChild(link);
    // O "Link" do teste: se o clique chega nele, a navegação seguiria (ele mesmo
    // impede o jsdom de tentar navegar de verdade).
    let chegouNoLink = false;
    link.addEventListener("click", (e) => {
      chegouNoLink = !e.defaultPrevented;
      e.preventDefault();
    });
    let cancelada = false;
    const clicar = () => {
      chegouNoLink = false;
      const evento = new MouseEvent("click", { bubbles: true, cancelable: true, button: 0 });
      link.dispatchEvent(evento);
      cancelada = evento.defaultPrevented && !chegouNoLink;
    };

    const { unmount } = render(<EditarCampanha id="c1" />);
    clicar();
    expect(confirmar).not.toHaveBeenCalled(); // sem mudança, nada a perguntar

    fireEvent.change(screen.getByLabelText("Nome da campanha"), { target: { value: "Outro nome" } });
    confirmar.mockReturnValue(false);
    clicar();
    expect(confirmar).toHaveBeenCalledTimes(1);
    expect(cancelada).toBe(true);

    confirmar.mockReturnValue(true);
    clicar();
    expect(cancelada).toBe(false);
    expect(chegouNoLink).toBe(true);

    unmount();
    confirmar.mockClear();
    clicar();
    expect(confirmar).not.toHaveBeenCalled();
    link.remove();
  });

  it("⭐ clique duplo no Salvar cria uma campanha só", async () => {
    let soltar: (v: { id: string }) => void = () => {};
    estado.criar.mockImplementation(() => new Promise((r) => (soltar = r)));
    render(<NovaCampanha />);
    fireEvent.change(screen.getByLabelText("Nome da campanha"), { target: { value: "Promo" } });
    fireEvent.change(screen.getByLabelText("Enviar pelo número"), { target: { value: CANAL } });
    fireEvent.change(screen.getByLabelText("Texto da mensagem"), { target: { value: "Oi" } });
    fireEvent.change(screen.getByLabelText("Com alguma destas etiquetas"), { target: { value: "vip" } });
    const botao = screen.getByRole("button", { name: "Salvar rascunho" });
    fireEvent.click(botao);
    fireEvent.click(botao);
    await act(async () => soltar({ id: "nova" }));
    await waitFor(() => expect(estado.push).toHaveBeenCalledWith("/app/campaigns/nova"));
    expect(estado.criar).toHaveBeenCalledTimes(1);
  });

  it("⭐ aviso da imagem da criação: tira o ?erro_imagem da URL e some ao escolher outra imagem", async () => {
    fetchMock.mockResolvedValue(
      json({ data: { storage_path: "org/campanhas/c1/y.jpg", mime: "image/jpeg", filename: "y.jpg", size_bytes: 10 } }, 201),
    );
    render(<EditarCampanha id="c1" erroDaImagem />);
    const AVISO = /a imagem não foi salva/;
    expect(screen.getByText(AVISO)).toBeInTheDocument();
    expect(estado.replace).toHaveBeenCalledWith("/app/campaigns/c1/edit");
    await act(async () => {
      fireEvent.change(screen.getByLabelText(/Escolher imagem/i, { selector: "input" }), {
        target: { files: [new File([new Uint8Array(10)], "y.jpg", { type: "image/jpeg" })] },
      });
    });
    await waitFor(() => expect(screen.queryByText(AVISO)).not.toBeInTheDocument());
  });

  it("⭐ janela que termina antes de começar: erro no campo e Salvar travado", () => {
    render(<EditarCampanha id="c1" />);
    expect(salvarEdicao()).toBeEnabled();
    fireEvent.change(screen.getByLabelText("Enviar só a partir das (hora)"), { target: { value: "20" } });
    fireEvent.change(screen.getByLabelText("Parar de enviar às (hora)"), { target: { value: "8" } });
    expect(screen.getByText("A janela precisa terminar depois de começar.")).toBeInTheDocument();
    expect(screen.getByLabelText("Parar de enviar às (hora)")).toHaveAttribute("aria-invalid", "true");
    expect(salvarEdicao()).toBeDisabled();
  });
});
