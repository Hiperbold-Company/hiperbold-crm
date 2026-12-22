/**
 * Telas de campanha:
 * - janela com uma hora só avisa e bloqueia salvar, iniciar, retomar e agendar;
 * - trocar o público no formulário descarta a contagem antiga;
 * - a Nova campanha hidrata mesmo com a lista de números já em memória;
 * - recusa do servidor na Configuração não vira erro solto nem apaga o digitado.
 */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useState } from "react";
import { hydrateRoot } from "react-dom/client";
import { renderToString } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { DetalheDaCampanha } from "@/app/app/campaigns/[id]/_client";
import { janelaQueVale } from "@/app/app/campaigns/_components/assistente/PassoQuando";
import { validarPasso, validarRascunho } from "@/app/app/campaigns/_components/assistenteDaCampanha";
import { CAMPOS_INICIAIS } from "@/app/app/campaigns/_components/camposDaCampanha";
import { NovaCampanha } from "@/app/app/campaigns/new/_client";
import { ConfiguracaoDeCampanhas } from "@/app/app/campaigns/settings/_client";
import { PROVIDER_EM_QUE_O_NUMERO_E_A_CONEXAO } from "@/lib/channels/capabilities";

const CANAL = "55555555-5555-4555-8555-555555555555";
const MEIA = "Preencha as duas horas ou deixe ambas em branco.";
const INICIO = "Enviar só a partir das (hora)";
const FIM = "Parar de enviar às (hora)";

const estado = vi.hoisted(() => ({
  status: "ready",
  inicio: null as number | null,
  fim: null as number | null,
  semCanais: false,
}));

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), replace: vi.fn() }) }));
vi.mock("@/hooks/i18n/useT", () => ({ useT: () => (chave: string) => chave }));
vi.mock("@/hooks/campanhas/useCampanhas", () => ({
  useCriarCampanha: () => ({ mutateAsync: vi.fn(), isPending: false }),
  // Como o react-query: `variables` é o pedido que gerou `data`.
  usePreviaDaAudiencia: () => {
    const [variables, setVariables] = useState<unknown>(undefined);
    return {
      variables,
      mutate: setVariables,
      isPending: false,
      data: variables ? { elegiveis: 7, excluidos: 0, motivos: {}, legenda: {}, truncado: false } : undefined,
    };
  },
  useModelosDaCampanha: () => ({ data: { modo: "text", modelos: [] }, isLoading: false }),
  useCampanha: () => ({
    data: {
      id: "c1",
      name: "Black Friday",
      status: estado.status,
      channel_session_id: CANAL,
      channel_session_ids: [],
      snapshot_total: 0,
      snapshot_eligible: 3,
      message_mode: "text",
      message_body: "Oi",
      base_legal: "consent",
      janela_inicio_hora: estado.inicio,
      janela_fim_hora: estado.fim,
      intervalo_segundos: null,
      teto_diario: null,
      teto_horario: null,
    },
    isLoading: false,
    isError: false,
  }),
  useMetricasDaCampanha: () => ({ data: undefined }),
  useDestinatarios: () => ({ data: { pages: [] }, hasNextPage: false }),
  useAcaoDeCampanha: () => ({ mutate: vi.fn(), isPending: false }),
  useEditarCampanha: () => ({ mutate: vi.fn(), isPending: false }),
}));
vi.mock("@/hooks/channels/useChannelSessions", () => ({
  useChannelSessions: () => ({
    data: estado.semCanais
      ? undefined
      : [{ id: CANAL, provider: PROVIDER_EM_QUE_O_NUMERO_E_A_CONEXAO, display_name: "Número QR" }],
    isLoading: false,
  }),
  channelLabel: (c: { display_name?: string | null }) => c.display_name ?? "",
}));
vi.mock("@/hooks/campanhas/useDestinoDaCampanha", () => ({
  useFunis: () => ({ data: [], isLoading: false }),
  useEtapas: () => ({ data: [], isLoading: false }),
  useAgentesPublicados: () => ({ data: [], isLoading: false }),
}));
vi.mock("@/hooks/contacts/useContactList", () => ({
  useContactList: () => ({ data: { pages: [] }, isLoading: false }),
}));

beforeEach(() => {
  Object.assign(estado, { status: "ready", inicio: null, fim: null, semCanais: false });
});
afterEach(() => vi.unstubAllGlobals());

const digitar = (rotulo: string, valor: string) =>
  fireEvent.change(screen.getByLabelText(rotulo), { target: { value: valor } });
const botao = (nome: string) => screen.getByRole("button", { name: nome });

describe("formulário e assistente", () => {
  it.each([INICIO, FIM])("só %s: avisa, marca o campo vazio e trava o salvar", (rotulo) => {
    render(<NovaCampanha />);
    digitar("Nome da campanha", "Promo");
    digitar("Enviar pelo número", CANAL);
    digitar("Texto da mensagem", "Oi");
    digitar("Com alguma destas tags", "vip");
    expect(botao("Salvar rascunho")).toBeEnabled();
    digitar(rotulo, "9");
    expect(screen.getByRole("alert")).toHaveTextContent(MEIA);
    expect(screen.getByLabelText(rotulo === INICIO ? FIM : INICIO)).toHaveAttribute("aria-invalid", "true");
    expect(botao("Salvar rascunho")).toBeDisabled();
  });

  it("no assistente, meia janela trava o rascunho e o passo, e não aparece como janela que vale", () => {
    const campos = { ...CAMPOS_INICIAIS, janelaInicio: "9" };
    const ctx = { ehOficial: false, modeloPronto: false, pessoas: 5, agora: new Date(), fuso: "America/Sao_Paulo" };
    expect(validarRascunho(campos, ctx).janela).toBe("janela");
    expect(validarPasso(4, campos, ctx).janela).toBe("janela");
    expect(janelaQueVale(campos, { inicio: 7, fim: 22 })).toEqual({ inicio: 7, fim: 22 });
  });
});

describe("trocar o público descarta a contagem", () => {
  it("a contagem some quando o filtro muda e não quando só o texto muda", () => {
    render(<NovaCampanha />);
    digitar("Com alguma destas tags", "vip");
    fireEvent.click(botao("Ver quantas pessoas"));
    expect(screen.getByText("7")).toBeInTheDocument();
    digitar("Texto da mensagem", "Olá");
    expect(screen.getByText("7")).toBeInTheDocument();
    digitar("Com alguma destas tags", "frio");
    expect(screen.queryByText("7")).not.toBeInTheDocument();
  });
});

describe("hidratação da Nova campanha", () => {
  it("lista de números já em memória no cliente não diverge do HTML do servidor", async () => {
    estado.semCanais = true;
    const caixa = document.createElement("div");
    caixa.innerHTML = renderToString(<NovaCampanha />);
    document.body.appendChild(caixa);
    estado.semCanais = false;
    const erros: unknown[] = [];
    const raiz = await act(async () =>
      hydrateRoot(caixa, <NovaCampanha />, { onRecoverableError: (e) => erros.push(e) }),
    );
    expect(erros).toEqual([]);
    expect(caixa.textContent).toContain("Número QR");
    act(() => raiz.unmount());
    caixa.remove();
  });
});

describe("detalhe da campanha", () => {
  it.each([
    ["ready", "Iniciar envio"],
    ["ready", "Agendar"],
    ["paused", "Retomar"],
  ])("%s com meia janela salva: %s fica travado", (status, nome) => {
    Object.assign(estado, { status, inicio: 9 });
    render(<DetalheDaCampanha id="c1" />);
    expect(botao(nome)).toBeDisabled();
    expect(botao("Salvar ritmo")).toBeDisabled();
    expect(screen.getByText(MEIA)).toBeInTheDocument();
  });

  it("digitar uma hora só trava o Iniciar e o Salvar ritmo", () => {
    render(<DetalheDaCampanha id="c1" />);
    expect(botao("Iniciar envio")).toBeEnabled();
    digitar(FIM, "18");
    expect(botao("Iniciar envio")).toBeDisabled();
    expect(botao("Salvar ritmo")).toBeDisabled();
  });

  it("fim antes do início trava o Salvar ritmo com a frase", () => {
    render(<DetalheDaCampanha id="c1" />);
    digitar(INICIO, "18");
    digitar(FIM, "9");
    expect(screen.getByText("A janela precisa terminar depois de começar.")).toBeInTheDocument();
    expect(botao("Salvar ritmo")).toBeDisabled();
  });
});

describe("configuração de campanhas", () => {
  const json = (corpo: unknown, status = 200) =>
    new Response(JSON.stringify(corpo), { status, headers: { "Content-Type": "application/json" } });

  function montar() {
    const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
      if (init?.method === "POST") return json({ error: { code: "validation_failed", message: "Recusado" } }, 422);
      if (String(url).includes("/settings/campanhas"))
        return json({
          data: {
            configuracao: {
              atribuicao_horas: 72,
              intervalo_segundos: null,
              janela_inicio_hora: null,
              janela_fim_hora: null,
              teto_diario: null,
              teto_horario: null,
            },
          },
        });
      return json({ data: [] });
    });
    vi.stubGlobal("fetch", fetchMock);
    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <ConfiguracaoDeCampanhas />
      </QueryClientProvider>,
    );
    return fetchMock;
  }

  it("meia janela avisa e trava o Salvar padrões", async () => {
    montar();
    await screen.findByLabelText(INICIO);
    digitar(INICIO, "9");
    expect(screen.getByRole("alert")).toHaveTextContent(MEIA);
    expect(botao("Salvar padrões")).toBeDisabled();
  });

  it.each([
    ["Texto", "Salvar texto"],
    ["Telefone com DDI e DDD", "Excluir das campanhas"],
  ])("recusa ao gravar %s: o digitado fica e nada estoura", async (rotulo, nome) => {
    const fetchMock = montar();
    await screen.findByLabelText(rotulo);
    if (rotulo === "Texto") digitar("Nome", "Primeiro");
    digitar(rotulo, "5511999999999");
    fireEvent.click(botao(nome));
    await waitFor(() => expect(fetchMock.mock.calls.some(([, i]) => i?.method === "POST")).toBe(true));
    await waitFor(() => expect(botao(nome)).toBeEnabled());
    expect(screen.getByLabelText(rotulo)).toHaveValue("5511999999999");
  });
});
