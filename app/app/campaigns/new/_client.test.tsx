// app/app/campaigns/new/_client.test.tsx
/**
 * O AVISO DO TETO NA PRÉVIA (#2402, #2404).
 *
 * `buscarCandidatos` devolve `truncado` quando o recorte bate o teto de 20.000
 * linhas de negócio; a tela é o ÚNICO lugar onde esse recibo vira informação
 * para o operador. Sem este teste o campo viaja do banco até aqui sem ninguém
 * conferir a última ponta — e a prévia volta a cortar calada.
 */
import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { PROVIDER_EM_QUE_O_NUMERO_E_A_CONEXAO } from "@/lib/channels/capabilities";

import { NovaCampanha } from "./_client";

const previa = vi.hoisted(() => ({
  isPending: false,
  mutate: vi.fn(),
  data: {
    total: 20_001,
    elegiveis: 500,
    excluidos: 0,
    motivos: {} as Record<string, number>,
    truncado: false,
    amostra: [] as Array<{ nome: string | null; motivo: string | null }>,
    legenda: {} as Record<string, string>,
  },
}));

const canais = vi.hoisted(() => ({
  data: [] as Array<{ id: string; provider: string; display_name: string }>,
  criar: vi.fn(async () => ({ id: "nova" })),
}));

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), replace: vi.fn() }) }));
vi.mock("@/hooks/i18n/useT", () => ({ useT: () => (chave: string) => chave }));
vi.mock("@/hooks/campanhas/useCampanhas", () => ({
  useCriarCampanha: () => ({ mutateAsync: canais.criar, isPending: false }),
  usePreviaDaAudiencia: () => previa,
  // Número por QR: o formulário mostra o campo de texto, que é o caso deste teste.
  useModelosDaCampanha: () => ({ data: { modo: "text", modelos: [] }, isLoading: false }),
}));
vi.mock("@/hooks/channels/useChannelSessions", () => ({
  useChannelSessions: () => ({ data: canais.data, isLoading: false }),
  channelLabel: (c: { display_name?: string | null }) => c.display_name ?? "Número sem nome",
}));
vi.mock("@/hooks/campanhas/useDestinoDaCampanha", () => ({
  useFunis: () => ({ data: [], isLoading: false }),
  useEtapas: () => ({ data: [], isLoading: false }),
  useAgentesPublicados: () => ({ data: [], isLoading: false }),
}));

const AVISO = /bateu o teto de 20\.000 negócios desta prévia/;

describe("prévia da nova campanha: o aviso do teto de 20.000", () => {
  beforeEach(() => {
    previa.data.truncado = false;
    previa.isPending = false;
  });

  it("recorte truncado: o operador VÊ o aviso na prévia", () => {
    previa.data.truncado = true;
    render(<NovaCampanha />);
    expect(screen.getByText(AVISO)).toBeInTheDocument();
  });

  it("recorte inteiro: nenhum aviso — o campo não vira ruído", () => {
    render(<NovaCampanha />);
    expect(screen.queryByText(AVISO)).not.toBeInTheDocument();
  });
});

describe("nova campanha: o intervalo em minutos no número não oficial", () => {
  const CANAL = "55555555-5555-4555-8555-555555555555";

  beforeEach(() => {
    canais.data = [{ id: CANAL, provider: PROVIDER_EM_QUE_O_NUMERO_E_A_CONEXAO, display_name: "Número QR" }];
    canais.criar.mockClear();
  });

  function preencherOBasico() {
    render(<NovaCampanha />);
    fireEvent.change(screen.getByLabelText("Nome da campanha"), { target: { value: "Promo" } });
    fireEvent.change(screen.getByLabelText("Enviar pelo número"), { target: { value: CANAL } });
    fireEvent.change(screen.getByLabelText("Texto da mensagem"), { target: { value: "Oi" } });
    fireEvent.change(screen.getByLabelText("Com alguma destas etiquetas"), { target: { value: "vip" } });
  }
  const salvar = () => screen.getByRole("button", { name: "Salvar rascunho" });

  it("o campo antigo em segundos saiu; o de minutos está no lugar", () => {
    preencherOBasico();
    expect(screen.queryByText("Intervalo mínimo entre mensagens (segundos)")).not.toBeInTheDocument();
    expect(screen.getByLabelText("Intervalo mínimo, em minutos")).toBeInTheDocument();
    expect(screen.getByLabelText("Intervalo máximo, em minutos")).toBeInTheDocument();
  });

  it("⭐ intervalo inválido trava o Salvar; válido manda os segundos e a variação", async () => {
    preencherOBasico();
    expect(salvar()).toBeEnabled();

    fireEvent.change(screen.getByLabelText("Intervalo mínimo, em minutos"), { target: { value: "5" } });
    fireEvent.change(screen.getByLabelText("Intervalo máximo, em minutos"), { target: { value: "2" } });
    expect(salvar()).toBeDisabled();

    fireEvent.change(screen.getByLabelText("Intervalo máximo, em minutos"), { target: { value: "8" } });
    expect(salvar()).toBeEnabled();
    fireEvent.click(salvar());
    await vi.waitFor(() => expect(canais.criar).toHaveBeenCalledTimes(1));
    expect(canais.criar).toHaveBeenCalledWith(
      expect.objectContaining({ intervalo_segundos: 300, intervalo_variacao_segundos: 180 }),
    );
  });

  it("em branco: herda o ritmo do número (intervalo nulo, variação 0)", async () => {
    preencherOBasico();
    fireEvent.click(salvar());
    await vi.waitFor(() => expect(canais.criar).toHaveBeenCalledTimes(1));
    expect(canais.criar).toHaveBeenCalledWith(
      expect.objectContaining({ intervalo_segundos: null, intervalo_variacao_segundos: 0 }),
    );
  });
});
