/**
 * O MODO DE TESTE DO NÚMERO NA TELA DA CAMPANHA.
 *
 * - Antes de "Iniciar envio": com `modo_de_teste` no payload, o aviso aparece
 *   com o nome do número (como a Central de Conexões o mostra) e a contagem.
 * - Depois do envio: a linha que falhou pelo modo de teste nomeia o número POR
 *   ONDE a pessoa saiu (com rodízio, pode não ser o principal) e dá o caminho.
 * - Sem `modo_de_teste`, nada aparece.
 * - A tela passa de "carregando" para "carregada" sem trocar a ordem dos hooks
 *   (o oficial derrubava a tela por chamar `useChannelSessions` depois do
 *   retorno de carregamento).
 */
import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { DetalheDaCampanha } from "./_client";

const PRINCIPAL = "aaaaaaaa-0000-4000-8000-000000000001";
const EXTRA = "bbbbbbbb-0000-4000-8000-000000000002";

const estado = vi.hoisted(() => ({
  carregando: false,
  modoDeTeste: null as { vao_falhar: number } | null,
  extras: [] as string[],
  linhas: [] as Array<Record<string, unknown>>,
  imagem: null as string | null,
  status: "ready",
  mutate: vi.fn(),
  agendadaPara: null as string | null,
}));

function campanha() {
  return {
    id: "c1",
    name: "Black Friday",
    status: estado.status,
    channel_session_id: PRINCIPAL,
    channel_session_ids: estado.extras,
    snapshot_total: 3,
    snapshot_eligible: 3,
    snapshot_excluded: 0,
    scheduled_at: estado.agendadaPara,
    started_at: null,
    completed_at: null,
    cancelled_at: null,
    created_at: "2026-12-01T00:00:00Z",
    created_by: null,
    message_mode: "text",
    description: null,
    message_body: "Oi {{nome}}",
    base_legal: "consent",
    lia_ref: null,
    audience_filter: {},
    content_version: 1,
    prepared_at: null,
    paused_at: null,
    failure_code: null,
    failure_detail: null,
    intervalo_segundos: null,
    janela_inicio_hora: null,
    janela_fim_hora: null,
    teto_diario: null,
    teto_horario: null,
    modo_de_teste: estado.modoDeTeste,
    media_storage_path: estado.imagem,
    media_mime: estado.imagem ? "image/jpeg" : null,
    media_filename: estado.imagem ? "foto.jpg" : null,
    media_size_bytes: estado.imagem ? 1024 : null,
  };
}

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), replace: vi.fn() }) }));
vi.mock("@/hooks/i18n/useT", () => ({ useT: () => (chave: string) => chave }));
vi.mock("@/hooks/campanhas/useCampanhas", () => ({
  useCampanha: () =>
    estado.carregando
      ? { data: undefined, isLoading: true, isError: false, refetch: vi.fn() }
      : { data: campanha(), isLoading: false, isError: false, refetch: vi.fn() },
  useMetricasDaCampanha: () => ({ data: undefined }),
  useDestinatarios: () => ({ data: { pages: [{ data: estado.linhas }] }, isLoading: false, hasNextPage: false }),
  useAcaoDeCampanha: () => ({ mutate: estado.mutate, isPending: false }),
  useEditarCampanha: () => ({ mutate: vi.fn(), mutateAsync: vi.fn(), isPending: false }),
  useModelosDaCampanha: () => ({ data: undefined, isLoading: false }),
}));
vi.mock("@/hooks/channels/useChannelSessions", () => ({
  useChannelSessions: () => ({
    data: [
      { id: PRINCIPAL, display_name: "Vendas SP" },
      { id: EXTRA, display_name: "Vendas RJ" },
    ],
    isLoading: false,
  }),
  channelLabel: (c: { display_name?: string | null }) => c.display_name ?? "Número sem nome",
}));
vi.mock("@/hooks/campanhas/useDestinoDaCampanha", () => ({
  useFunis: () => ({ data: [], isLoading: false }),
  useEtapas: () => ({ data: [], isLoading: false }),
  useAgentesPublicados: () => ({ data: [], isLoading: false }),
}));
vi.mock("@/hooks/contacts/useContactList", () => ({
  useContactList: () => ({ data: { pages: [] }, isLoading: false }),
}));

afterEach(() => {
  estado.carregando = false;
  estado.modoDeTeste = null;
  estado.extras = [];
  estado.linhas = [];
  estado.imagem = null;
  estado.status = "ready";
  estado.agendadaPara = null;
  estado.mutate.mockReset();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

function falhou(extra: Record<string, unknown>) {
  return {
    id: "d1",
    contact_id: "k1",
    channel_session_id: EXTRA,
    status: "failed",
    eligibility_status: "eligible",
    exclusion_reason: null,
    legenda_da_exclusao: null,
    motivo_da_falha: "Envio automático bloqueado pelo modo de teste do canal.",
    codigo_da_falha: "pre_go_live",
    sent_at: null,
    delivered_at: null,
    read_at: null,
    replied_at: null,
    opted_out_at: null,
    last_error_code: "send_failed",
    created_at: "2026-12-01T00:00:00Z",
    contacts: { name: "Ana", display_name: null },
    ...extra,
  };
}

describe("modo de teste do número na tela da campanha", () => {
  it("avisa antes de iniciar, com o nome do número e a contagem", () => {
    estado.modoDeTeste = { vao_falhar: 2 };
    render(<DetalheDaCampanha id="c1" />);
    const aviso = screen.getByTestId("aviso-modo-de-teste");
    expect(aviso).toHaveTextContent("O número Vendas SP está em modo de teste: 2 destinatários desta campanha vão falhar.");
  });

  it("com rodízio, o aviso diz que a conta é do número principal", () => {
    estado.modoDeTeste = { vao_falhar: 2 };
    estado.extras = [EXTRA];
    render(<DetalheDaCampanha id="c1" />);
    expect(screen.getByTestId("aviso-modo-de-teste")).toHaveTextContent("O número principal Vendas SP");
  });

  it("sem modo de teste, não há aviso", () => {
    render(<DetalheDaCampanha id="c1" />);
    expect(screen.queryByTestId("aviso-modo-de-teste")).toBeNull();
  });

  it("a linha que falhou nomeia o número por onde a pessoa saiu e dá o caminho", () => {
    estado.linhas = [falhou({})];
    render(<DetalheDaCampanha id="c1" />);
    const motivo = screen.getByTestId("motivo-da-falha");
    expect(motivo).toHaveTextContent("O número Vendas RJ está em modo de teste");
    expect(motivo).toHaveTextContent("Configurar acesso da IA");
    expect(motivo).not.toHaveTextContent("Envio automático bloqueado");
  });

  it("outra falha segue mostrando a frase de antes", () => {
    estado.linhas = [falhou({ codigo_da_falha: "131050", motivo_da_falha: "Frase da plataforma" })];
    render(<DetalheDaCampanha id="c1" />);
    expect(screen.getByTestId("motivo-da-falha")).toHaveTextContent("Frase da plataforma");
  });

  it("passa de carregando para carregada sem derrubar a tela", () => {
    estado.carregando = true;
    const { rerender } = render(<DetalheDaCampanha id="c1" />);
    estado.carregando = false;
    estado.modoDeTeste = { vao_falhar: 1 };
    rerender(<DetalheDaCampanha id="c1" />);
    expect(screen.getByText("Black Friday")).toBeInTheDocument();
    expect(screen.getByTestId("aviso-modo-de-teste")).toHaveTextContent("1 destinatário desta campanha vai falhar.");
  });
});

describe("a seção Mensagem do detalhe", () => {
  it("⭐ mostra o texto salvo e a prévia, com a imagem ligada pela URL assinada", async () => {
    estado.imagem = "org/campanhas/c1/x.jpg";
    const fetchMock = vi.fn(async (_url: string) =>
      new Response(JSON.stringify({ data: { url: "https://assinada.test/x.jpg" } }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      }),
    );
    vi.stubGlobal("fetch", fetchMock);
    render(<DetalheDaCampanha id="c1" />);
    expect(screen.getByText("Oi {{nome}}")).toBeInTheDocument();
    expect(screen.getByTestId("previa-texto")).toHaveTextContent("Oi Maria Silva");
    expect(await screen.findByTestId("previa-imagem")).toHaveAttribute("src", "https://assinada.test/x.jpg");
    expect(String(fetchMock.mock.calls[0]![0])).toBe("/api/v1/campaigns/c1/media");
  });

  it("sem imagem ligada: não pede URL nenhuma", () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    render(<DetalheDaCampanha id="c1" />);
    expect(screen.queryByTestId("previa-imagem")).not.toBeInTheDocument();
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("Agendar e teste para mim no detalhe", () => {
  function abrirEPreencher() {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-04T12:00:00Z")); // 09:00 em Brasília
    render(<DetalheDaCampanha id="c1" />);
    fireEvent.click(screen.getByRole("button", { name: "Agendar" }));
    expect(screen.getByTestId("dialogo-agendar-campanha")).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("Data"), { target: { value: "2026-12-05" } });
    fireEvent.change(screen.getByLabelText("Horário"), { target: { value: "10:00" } });
    fireEvent.click(screen.getByRole("button", { name: "Confirmar agendamento" }));
  }

  it("Agendar abre o diálogo e manda scheduled_at; fecha no sucesso", () => {
    abrirEPreencher();
    expect(estado.mutate).toHaveBeenCalledTimes(1);
    const [entrada, opcoes] = estado.mutate.mock.calls[0] as [Record<string, unknown>, { onSuccess?: () => void }];
    expect(entrada).toEqual({ acao: "agendar", corpo: { scheduled_at: "2026-12-05T13:00:00.000Z" } });
    act(() => opcoes.onSuccess?.());
    expect(screen.queryByTestId("dialogo-agendar-campanha")).not.toBeInTheDocument();
  });

  it("Agendar com erro: o diálogo fica aberto", () => {
    abrirEPreencher();
    expect(estado.mutate).toHaveBeenCalledTimes(1);
    // Sem `onSuccess` (o hook mostra o erro): o diálogo segue na tela.
    expect(screen.getByTestId("dialogo-agendar-campanha")).toBeInTheDocument();
  });

  it("'Enviar um teste para mim' só aparece com a campanha pronta (ready)", () => {
    const { unmount } = render(<DetalheDaCampanha id="c1" />);
    expect(screen.getByRole("button", { name: "Enviar um teste para mim" })).toBeInTheDocument();
    unmount();
    for (const status of ["draft", "running", "scheduled", "completed"]) {
      estado.status = status;
      const r = render(<DetalheDaCampanha id="c1" />);
      expect(screen.queryByRole("button", { name: "Enviar um teste para mim" }), status).not.toBeInTheDocument();
      r.unmount();
    }
  });

  it("campanha agendada mostra 'Agendada para…' no fuso da empresa", () => {
    estado.status = "scheduled";
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-04T12:00:00Z"));
    estado.agendadaPara = "2026-12-06T01:30:00.000Z";
    render(<DetalheDaCampanha id="c1" />);
    expect(screen.getByTestId("agendada-para")).toHaveTextContent("Agendada para 05/12 às 22:30");
  });
});
