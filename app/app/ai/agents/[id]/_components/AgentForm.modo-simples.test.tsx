/**
 * MODO SIMPLES DO EDITOR DO AGENTE (porte do oficial 1.132, #5431 entregue pelo #5559).
 *
 * Agente novo abre no simples; agente com ajuste fora do simples abre no
 * avançado; a preferência do navegador só LIGA o avançado; salvar pelo simples
 * preserva o que está escondido; erro em campo escondido vira aviso com a porta.
 *
 * Adaptado ao fork: o agente de teste usa a chave do plano (OpenRouter com
 * `credential_id: null`), o único par que o fork aceita sem credencial — com o
 * `anthropic` na chave da instalação, como no oficial, o fork recusa o par e o
 * Salvar nunca habilitaria.
 */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import "@testing-library/jest-dom/vitest";

const ORG = "33333333-3333-4333-8333-333333333333";
const AGENTE = "44444444-4444-4444-8444-444444444444";

const acoes = vi.hoisted(() => ({ salvar: vi.fn(), publicar: vi.fn(), criar: vi.fn() }));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn(), replace: vi.fn() }),
  usePathname: () => `/app/ai/agents/${AGENTE}`,
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn(), message: vi.fn() } }));
vi.mock("@/app/app/ai/agents/[id]/_actions", () => ({
  saveAgentDraftAction: acoes.salvar,
  publishAgentAction: acoes.publicar,
  createMcpAgentAction: acoes.criar,
}));

import { AgentForm, temConfiguracaoAvancada } from "@/app/app/ai/agents/[id]/_components/AgentForm";
import { ProvedorDoRedesign } from "@/lib/redesign/contexto";

const AGENTE_ROW = {
  id: AGENTE,
  organization_id: ORG,
  name: "Sofia",
  description: "assistente do consultório",
  priority: 0,
  model: "openai/gpt-5-mini",
  system_prompt: "x",
  is_active: true,
  is_default: false,
  config: {},
  guardrails: [],
  active_kb_version_id: null,
  kind: "mcp_agent",
  published_version_id: null,
  archived_at: null,
  created_at: "2026-01-01T00:00:00Z",
  updated_at: "2026-01-01T00:00:00Z",
};

const PROMPT = "Você é a Sofia, assistente do consultório. Atenda com acolhimento.";
const FOLLOWUP_LIGADO = { enabled: true, flow_pointer_ids: [] };

/** Agente sem nada fora do modo simples: os padrões do schema, follow-up desligado. */
function versaoSimples(extra: Record<string, unknown> = {}) {
  return {
    id: "v1",
    organization_id: ORG,
    agent_id: AGENTE,
    version_number: 1,
    status: "draft",
    system_prompt: PROMPT,
    provider: "openrouter",
    model: "openai/gpt-5-mini",
    credential_id: null,
    tool_ids: [],
    channel_session_id: null,
    max_steps: 10,
    token_budget: 50000,
    cost_budget_cents: 50,
    history_message_window: 20,
    history_token_window: 8000,
    handoff_keywords: ["falar com humano", "atendente", "pessoa real"],
    handoff_tool_enabled: true,
    cases_enabled: false,
    split_messages: false,
    split_max_chars: 600,
    followup: { enabled: false, flow_pointer_ids: [] },
    operator_enabled: false,
    operator_model: null,
    operator_tool_ids: [],
    pipeline_ids: [],
    knowledge_source_ids: [],
    trigger_config: null,
    published_at: null,
    superseded_at: null,
    created_at: "2026-01-01T00:00:00Z",
    created_by: null,
    ...extra,
  };
}

function editar(v: Record<string, unknown>, extra: Record<string, unknown> = {}) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={qc}>
      <AgentForm
        mode="edit"
        agent={AGENTE_ROW as never}
        credentials={[]}
        channelSessions={[]}
        draft={v as never}
        published={null}
        base={v as never}
        draftObsoleto={null}
        provedoresDaInstalacao={["openrouter"]}
        {...extra}
      />
    </QueryClientProvider>,
  );
}

function sujarOPrompt() {
  fireEvent.change(screen.getByDisplayValue(PROMPT), {
    target: { value: "Você é a Sofia. Convide para a avaliação." },
  });
}

const PREFERENCIA = "agente-configuracao-avancada";

describe("modo em que o editor abre (doc 434, opção C)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    window.localStorage.removeItem(PREFERENCIA);
    acoes.salvar.mockResolvedValue({ ok: true, data: { version_id: "v1", version_number: 2 } });
  });

  it("agente NOVO abre no modo simples", () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={qc}>
        <AgentForm mode="create" credentials={[]} channelSessions={[]} />
      </QueryClientProvider>,
    );
    expect(screen.getByText("Configuração simples")).toBeInTheDocument();
    expect(screen.queryByText("Freios de segurança")).not.toBeInTheDocument();
    expect(screen.getByTestId("de-onde-tira-as-respostas")).toBeInTheDocument();
  });

  it("no simples, com número conectado e nenhum escolhido, a tela diz onde conseguir ou trocar o número", () => {
    // O avançado sempre teve este link; o simples (que é onde o agente novo
    // abre) só o mostrava com ZERO números, e Conexões não está no menu lateral.
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={qc}>
        <AgentForm
          mode="create"
          credentials={[]}
          channelSessions={[
            { id: "55555555-5555-4555-8555-555555555555", display_name: "Recepção", phone_number: null, status: "WORKING" } as never,
          ]}
        />
      </QueryClientProvider>,
    );
    expect(screen.getByText("Configuração simples")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Gerenciar números em Conexões" })).toHaveAttribute(
      "href",
      "/app/connections",
    );
  });

  it("agente sem ajuste avançado abre no simples e mantém os controles avançados fora da tela", () => {
    editar(versaoSimples());
    expect(screen.getByText("Configuração simples")).toBeInTheDocument();
    expect(screen.getByLabelText("Instruções do agente")).toBeInTheDocument();
    expect(screen.queryByText("Freios de segurança")).not.toBeInTheDocument();
    // O simples DESMONTA a grade: o campo de nome existe uma vez só.
    expect(screen.getAllByLabelText("Nome")).toHaveLength(1);
  });

  it("agente com follow-up ligado abre no AVANÇADO, mesmo com a preferência do navegador no simples", () => {
    window.localStorage.setItem(PREFERENCIA, "false");
    editar(versaoSimples({ followup: FOLLOWUP_LIGADO }));
    expect(screen.getByText("Configuração avançada")).toBeInTheDocument();
    expect(screen.getByText("Freios de segurança")).toBeInTheDocument();
  });

  it("agente com outro modelo que o da organização abre no avançado", () => {
    editar(versaoSimples(), { provedorPadrao: "openrouter", modeloPadrao: "anthropic/claude-haiku-5" });
    expect(screen.getByText("Freios de segurança")).toBeInTheDocument();
  });

  it("a preferência do navegador LIGA o avançado num agente sem ajuste", async () => {
    window.localStorage.setItem(PREFERENCIA, "true");
    editar(versaoSimples());
    expect(await screen.findByText("Freios de segurança")).toBeInTheDocument();
  });

  it("voltar ao simples num agente com ajuste avisa que há ajustes escondidos", () => {
    editar(versaoSimples({ max_steps: 17 }));
    fireEvent.click(screen.getByRole("button", { name: "Usar modo simples" }));
    expect(screen.getByText(/Este agente tem ajustes avançados\./)).toBeInTheDocument();
  });

  it("mantém valores avançados no payload ao salvar pelo modo simples", async () => {
    editar(versaoSimples({ max_steps: 17, tool_ids: ["crm_search_contacts"] }));
    fireEvent.click(screen.getByRole("button", { name: "Usar modo simples" }));
    expect(screen.queryByText("Freios de segurança")).not.toBeInTheDocument();
    sujarOPrompt();
    fireEvent.click(screen.getByRole("button", { name: /salvar rascunho/i }));
    await waitFor(() => expect(acoes.salvar).toHaveBeenCalled());
    const enviado = acoes.salvar.mock.calls[0]?.[1] as { max_steps: number; tool_ids: string[] };
    expect(enviado.max_steps).toBe(17);
    expect(enviado.tool_ids).toEqual(["crm_search_contacts"]);
  });
});

describe("modo simples — erro em campo escondido", () => {
  beforeEach(() => window.localStorage.removeItem(PREFERENCIA));

  it("mostra o motivo e a porta para o avançado em vez de só travar o Salvar", () => {
    // Sem chave da instalação para o provedor: erro num campo que o simples não mostra.
    editar(versaoSimples(), { provedoresDaInstalacao: [] });
    const aviso = screen.getByTestId("erro-em-campo-avancado");
    fireEvent.click(within(aviso).getByRole("button", { name: /abrir configurações avançadas/i }));
    expect(screen.getByText("Freios de segurança")).toBeInTheDocument();
  });

  it("o desvio para consertar o campo NÃO vira preferência do navegador", () => {
    editar(versaoSimples(), { provedoresDaInstalacao: [] });
    const aviso = screen.getByTestId("erro-em-campo-avancado");
    fireEvent.click(within(aviso).getByRole("button", { name: /abrir configurações avançadas/i }));
    expect(window.localStorage.getItem(PREFERENCIA)).toBeNull();
  });
});

describe("temConfiguracaoAvancada — o que conta como ajuste fora do simples", () => {
  it("agente nos padrões não tem ajuste", () => {
    expect(temConfiguracaoAvancada(versaoSimples() as never)).toBe(false);
    expect(
      temConfiguracaoAvancada(versaoSimples() as never, {
        prioridade: 0,
        provedorPadrao: "openrouter",
        modeloPadrao: "openrouter/openai/gpt-5-mini",
        provedoresDaInstalacao: ["openrouter"],
      }),
    ).toBe(false);
  });

  it("o gatilho que a tela grava em todo agente novo não é ajuste; público por origem é", () => {
    const gatilhoDaTela = {
      events: ["message"],
      filters: { ignore_groups: true, ignore_self: true, keyword_regex: null, business_hours: null },
      concurrency: "one_per_conversation",
    };
    expect(temConfiguracaoAvancada(versaoSimples({ trigger_config: gatilhoDaTela }) as never)).toBe(false);
    const comPublico = { ...gatilhoDaTela, filters: { ...gatilhoDaTela.filters, include_tags: ["vip"] } };
    expect(temConfiguracaoAvancada(versaoSimples({ trigger_config: comPublico }) as never)).toBe(true);
  });

  it("ferramenta do servidor externo não conta; capacidade do sistema conta", () => {
    expect(
      temConfiguracaoAvancada(versaoSimples({ tool_ids: ["mcp_externo:leitura:buscar_carros"] }) as never),
    ).toBe(false);
    expect(temConfiguracaoAvancada(versaoSimples({ tool_ids: ["crm_search_contacts"] }) as never)).toBe(true);
  });

  it.each([
    ["prioridade própria", {}, { prioridade: 5 }],
    // A OpenAI CONECTADA é o que o agente novo escolheria: openrouter na chave
    // do plano é escolha de quem mexeu no avançado.
    [
      "outra empresa de IA",
      {},
      { provedorPadrao: "openai", escolhaInicial: { provider: "openai", credentialId: "cred-openai" } },
    ],
    ["outro modelo", {}, { modeloPadrao: "anthropic/claude-haiku-5" }],
    ["chave própria onde a instalação tem chave", { credential_id: "cred-1" }, { provedoresDaInstalacao: ["openrouter"] }],
    ["palavras de transferência trocadas", { handoff_keywords: ["humano"] }, {}],
    ["follow-up ligado", { followup: FOLLOWUP_LIGADO }, {}],
    ["limite de ações", { max_steps: 17 }, {}],
    ["mensagens partidas", { split_messages: true }, {}],
    ["voz ligada", { voz_enabled: true }, {}],
    ["quando a voz responde (só do fork)", { voz_quando: "sempre" }, {}],
    ["pausa mínima entre respostas", { reply_min_interval_ms: 3000 }, {}],
  ])("%s conta como ajuste", (_nome, naVersao, daOrg) => {
    expect(temConfiguracaoAvancada(versaoSimples(naVersao) as never, daOrg)).toBe(true);
  });

  it("chave própria sem chave na instalação é a única saída, não ajuste", () => {
    expect(temConfiguracaoAvancada(versaoSimples({ credential_id: "cred-1" }) as never, {})).toBe(false);
  });
});

describe("temConfiguracaoAvancada — a escolha do agente novo é padrão", () => {
  const PLANO = { provider: "openrouter", credentialId: null, modelo: "openai/gpt-6-luna" };
  const doSimples = { model: "openai/gpt-6-luna" };

  it("chave do plano com o modelo que o simples pré-escolhe não é ajuste, mesmo com settings.llm noutro par", () => {
    expect(
      temConfiguracaoAvancada(versaoSimples(doSimples) as never, {
        provedorPadrao: "anthropic",
        modeloPadrao: "anthropic/claude-sonnet-4-6",
        provedoresDaInstalacao: ["openrouter"],
        escolhaInicial: PLANO,
      }),
    ).toBe(false);
  });

  it("outro modelo na chave do plano continua ajuste", () => {
    expect(
      temConfiguracaoAvancada(versaoSimples({ model: "anthropic/claude-haiku-5" }) as never, {
        provedorPadrao: "anthropic",
        modeloPadrao: "anthropic/claude-sonnet-4-6",
        escolhaInicial: PLANO,
      }),
    ).toBe(true);
  });
});

describe("ciclo: criar pelo simples, salvar e reabrir", () => {
  const MODELO_DO_PLANO = "openai/gpt-6-luna";

  beforeEach(() => {
    vi.clearAllMocks();
    window.localStorage.removeItem(PREFERENCIA);
    acoes.criar.mockResolvedValue({ ok: true, data: { agent_id: AGENTE } });
    // O catálogo da chave do plano: é dele que o seletor escondido pré-escolhe o modelo.
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response(
            JSON.stringify({ data: { models: [], modelos_da_instalacao: [MODELO_DO_PLANO] } }),
            { status: 200, headers: { "content-type": "application/json" } },
          ),
      ),
    );
  });
  afterEach(() => vi.unstubAllGlobals());

  async function criarPeloSimples(llm: Record<string, unknown>) {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const tela = render(
      <QueryClientProvider client={qc}>
        <AgentForm
          mode="create"
          credentials={[]}
          channelSessions={[]}
          provedoresDaInstalacao={["openrouter"]}
          {...llm}
        />
      </QueryClientProvider>,
    );
    expect(screen.getByText("Configuração simples")).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("Nome"), { target: { value: "Sofia" } });
    fireEvent.change(screen.getByLabelText("Instruções do agente"), { target: { value: PROMPT } });
    const criar = screen.getByRole("button", { name: /criar agente/i });
    await waitFor(() => expect(criar).toBeEnabled());
    fireEvent.click(criar);
    await waitFor(() => expect(acoes.criar).toHaveBeenCalled());
    tela.unmount();
    const enviado = acoes.criar.mock.calls[0]?.[0] as { version: Record<string, unknown> };
    // A versão como o banco a devolve: o que a tela enviou, mais as colunas de registro.
    return versaoSimples({ ...enviado.version, trigger_config: enviado.version.trigger_config ?? null });
  }

  it.each([
    ["organização sem settings.llm", {}],
    [
      "organização com settings.llm num provedor que ela não conectou",
      { provedorPadrao: "anthropic", modeloPadrao: "anthropic/claude-sonnet-4-6" },
    ],
  ])("%s: reabre no simples", async (_nome, llm) => {
    const versao = await criarPeloSimples(llm);
    expect(versao.provider).toBe("openrouter");
    expect(versao.credential_id).toBeNull();
    expect(versao.model).toBe(MODELO_DO_PLANO);
    editar(versao, { ...llm, modeloDoPlano: MODELO_DO_PLANO });
    expect(screen.getByText("Configuração simples")).toBeInTheDocument();
    expect(screen.queryByText(/Este agente tem ajustes avançados\./)).not.toBeInTheDocument();
  });

  it("controle: com o provedor padrão CONECTADO, o mesmo agente na chave do plano abre no avançado", async () => {
    const versao = await criarPeloSimples({});
    editar(versao, {
      provedorPadrao: "anthropic",
      modeloDoPlano: MODELO_DO_PLANO,
      credentials: [
        {
          id: "cred-anthropic",
          organization_id: ORG,
          provider: "anthropic",
          label: "a",
          api_key_last4: "abcd",
          validated_at: "2026-09-02T00:00:00Z",
          validation_error: null,
          models_available: null,
          is_active: true,
          created_by: null,
          created_at: "2026-09-02T00:00:00Z",
          updated_at: "2026-09-02T00:00:00Z",
        },
      ],
    });
    expect(screen.getByText("Configuração avançada")).toBeInTheDocument();
  });
});

/**
 * FASE 15 DO DESIGN — o modo simples com a chave do redesign LIGADA: a barra de
 * modo vira o seletor segmentado Simples | Avançado (mesma ação) e as peças do
 * simples ganham `data-rd-agente`. Desligada, nenhuma marca e a barra do
 * oficial. jsdom não pinta: isto prova a marcação e a ação, não a aparência.
 */
describe("fase 15 — modo simples no redesign", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    window.localStorage.removeItem(PREFERENCIA);
  });

  function editarNoRedesign(v: Record<string, unknown>) {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    return render(
      <QueryClientProvider client={qc}>
        <ProvedorDoRedesign ligado>
          <AgentForm
            mode="edit"
            agent={AGENTE_ROW as never}
            credentials={[]}
            channelSessions={[]}
            draft={v as never}
            published={null}
            base={v as never}
            draftObsoleto={null}
            provedoresDaInstalacao={["openrouter"]}
          />
        </ProvedorDoRedesign>
      </QueryClientProvider>,
    );
  }

  it("ligado: seletor Simples | Avançado troca o modo e as peças do simples levam a marca", () => {
    const { container } = editarNoRedesign(versaoSimples());
    const seletor = screen.getByRole("group", { name: "Modo do editor" });
    expect(seletor).toHaveAttribute("data-rd-agente", "seg");
    expect(within(seletor).getByRole("button", { name: "Simples" })).toHaveAttribute("aria-pressed", "true");
    expect(screen.queryByText("Configuração simples")).not.toBeInTheDocument();
    expect(container.querySelector('[data-rd-agente="simples"]')).not.toBeNull();
    expect(container.querySelectorAll('[data-rd-agente="cartao"]')).toHaveLength(3);
    expect(screen.getByTestId("de-onde-tira-as-respostas")).toHaveAttribute("data-rd-agente", "grupo");

    fireEvent.click(within(seletor).getByRole("button", { name: "Avançado" }));
    expect(within(seletor).getByRole("button", { name: "Avançado" })).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByText("Freios de segurança")).toBeInTheDocument();
    expect(container.querySelector('[data-rd-agente="simples"]')).toBeNull();
  });

  it("ligado: o aviso de ajustes avançados fala do modo Avançado", () => {
    editarNoRedesign(versaoSimples({ max_steps: 17 }));
    fireEvent.click(screen.getByRole("button", { name: "Simples" }));
    expect(
      screen.getByText("Este agente tem ajustes avançados. Abra o modo Avançado para conferir."),
    ).toHaveAttribute("data-rd-agente", "aviso");
  });

  it("desligado: a barra do oficial e nenhuma marca do agente", () => {
    editar(versaoSimples());
    expect(screen.getByText("Configuração simples")).toBeInTheDocument();
    expect(screen.queryByRole("group", { name: "Modo do editor" })).not.toBeInTheDocument();
    expect(document.querySelector("[data-rd-agente]")).toBeNull();
  });
});
