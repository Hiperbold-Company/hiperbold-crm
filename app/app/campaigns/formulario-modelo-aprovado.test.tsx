// app/app/campaigns/formulario-modelo-aprovado.test.tsx
/**
 * O FORMULÁRIO ÚNICO NO NÚMERO OFICIAL (patch 2.10.2).
 *
 * - Uma prévia do modelo só por tela (`previa-modelo`), agora dentro do balão
 *   "Como a pessoa vai ver".
 * - Imagem só com modelo de cabeçalho de imagem.
 * - O corpo leva o modelo (sem texto livre), a variação zerada e NÃO leva
 *   `intervalo_segundos`: a tela não o mostra no oficial, e mandá-lo nulo
 *   apagaria em silêncio um intervalo fixo salvo.
 */
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { modoDeCampanhaDoCanal, PROVIDERS_DE_TELEFONE } from "@/lib/channels/capabilities";

import { EditarCampanha } from "./[id]/edit/_client";
import { NovaCampanha } from "./new/_client";

const CANAL = "88888888-8888-4888-8888-888888888888";
const OFICIAL = PROVIDERS_DE_TELEFONE.find((p) => modoDeCampanhaDoCanal(p) === "template")!;

const estado = vi.hoisted(() => ({ push: vi.fn(), criar: vi.fn(), editar: vi.fn() }));

const MODELOS = vi.hoisted(() => [
  {
    name: "promo_img",
    language: "pt_BR",
    status: "APPROVED",
    category: "MARKETING",
    aprovado: true,
    parameter_format: null,
    components: [
      { type: "HEADER", format: "IMAGE", example: { header_handle: ["https://exemplo.test/x.jpg"] } },
      { type: "BODY", text: "Oferta da semana" },
    ],
    saved_values: {},
    variaveis: [],
  },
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
]);

const CAMPANHA = vi.hoisted(() => ({
  id: "c2",
  name: "Oficial",
  status: "draft",
  channel_session_id: "88888888-8888-4888-8888-888888888888",
  channel_session_ids: [],
  base_legal: "consent",
  lia_ref: null,
  audience_filter: { com_alguma_tag: ["vip"], limite: 100 },
  message_body: null,
  message_mode: "template",
  provider_template_name: "promo_sem",
  provider_template_language: "pt_BR",
  provider_template_variables: {},
  pipeline_id: null,
  stage_id: null,
  agent_id: null,
  intervalo_segundos: 120,
  intervalo_variacao_segundos: 0,
  janela_inicio_hora: null,
  janela_fim_hora: null,
  teto_diario: null,
  teto_horario: null,
  velocidade: "rapida",
  media_storage_path: null,
}));

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: estado.push, replace: vi.fn() }) }));
vi.mock("@/hooks/i18n/useT", () => ({ useT: () => (chave: string) => chave }));
vi.mock("@/hooks/campanhas/useCampanhas", () => ({
  useCriarCampanha: () => ({ mutateAsync: estado.criar, isPending: false }),
  useCampanha: () => ({ data: CAMPANHA, isLoading: false }),
  useEditarCampanha: () => ({ mutateAsync: estado.editar, isPending: false }),
  usePreviaDaAudiencia: () => ({ isPending: false, mutate: vi.fn(), data: undefined }),
  useModelosDaCampanha: (canal: string) => ({
    data: canal ? { modo: "template", modelos: MODELOS } : undefined,
    isLoading: false,
    isFetching: false,
    refetch: vi.fn(),
  }),
}));
vi.mock("@/hooks/channels/useChannelSessions", () => ({
  useChannelSessions: () => ({
    data: [{ id: CANAL, provider: OFICIAL, display_name: "Número oficial" }],
    isLoading: false,
  }),
  channelLabel: (c: { display_name?: string | null }) => c.display_name ?? "Número sem nome",
}));
vi.mock("@/hooks/campanhas/useDestinoDaCampanha", () => ({
  useFunis: () => ({ data: [], isLoading: false }),
  useEtapas: () => ({ data: [], isLoading: false }),
  useAgentesPublicados: () => ({ data: [], isLoading: false }),
}));

beforeEach(() => {
  estado.push.mockReset();
  estado.criar.mockReset().mockResolvedValue({ id: "nova" });
  estado.editar.mockReset().mockResolvedValue({ id: "c2" });
});

describe("criação pelo número oficial", () => {
  it("⭐ uma prévia do modelo só; imagem só com cabeçalho de imagem; corpo com o modelo", async () => {
    render(<NovaCampanha />);
    fireEvent.change(screen.getByLabelText("Nome da campanha"), { target: { value: "Promo" } });
    fireEvent.change(screen.getByLabelText("Enviar pelo número"), { target: { value: CANAL } });
    fireEvent.change(screen.getByLabelText("Com alguma destas etiquetas"), { target: { value: "vip" } });
    expect(screen.queryByLabelText("Texto da mensagem")).not.toBeInTheDocument();

    const mensagem = screen.getByTestId("secao-mensagem");
    fireEvent.change(screen.getByLabelText("Modelo aprovado"), { target: { value: "promo_sem|pt_BR" } });
    expect(screen.getAllByTestId("previa-modelo")).toHaveLength(1);
    expect(within(screen.getByTestId("previa-da-mensagem")).getByTestId("previa-modelo")).toHaveTextContent(
      "Bom dia, temos novidade",
    );
    expect(within(mensagem).queryByText("Imagem (opcional)")).not.toBeInTheDocument();

    fireEvent.change(screen.getByLabelText("Modelo aprovado"), { target: { value: "promo_img|pt_BR" } });
    expect(screen.getAllByTestId("previa-modelo")).toHaveLength(1);
    expect(within(mensagem).getByText("Imagem (opcional)")).toBeInTheDocument();
    // No oficial o texto não vira legenda: a ajuda do não oficial não aparece.
    expect(within(mensagem).queryByText("O texto da mensagem vai como legenda da imagem.")).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Salvar rascunho" }));
    await waitFor(() => expect(estado.criar).toHaveBeenCalledTimes(1));
    const corpo = estado.criar.mock.calls[0]![0] as Record<string, unknown>;
    expect(corpo).toMatchObject({
      message_mode: "template",
      provider_template_name: "promo_img",
      provider_template_language: "pt_BR",
      intervalo_variacao_segundos: 0,
      channel_session_ids: [],
    });
    expect(corpo).not.toHaveProperty("message_body");
    expect(corpo).not.toHaveProperty("intervalo_segundos");
  });
});

describe("edição pelo número oficial", () => {
  it("⭐ o PATCH não apaga o intervalo fixo salvo e mantém a velocidade rápida", async () => {
    render(<EditarCampanha id="c2" />);
    expect(screen.getAllByTestId("previa-modelo")).toHaveLength(1);
    fireEvent.click(screen.getByRole("button", { name: "Salvar alterações" }));
    await waitFor(() => expect(estado.editar).toHaveBeenCalledTimes(1));
    const corpo = estado.editar.mock.calls[0]![0] as Record<string, unknown>;
    expect(corpo).toMatchObject({
      message_mode: "template",
      provider_template_name: "promo_sem",
      intervalo_variacao_segundos: 0,
      velocidade: "rapida",
    });
    expect(corpo).not.toHaveProperty("intervalo_segundos");
    expect(corpo).not.toHaveProperty("message_body");
  });
});
