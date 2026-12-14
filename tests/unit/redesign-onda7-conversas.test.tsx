/**
 * ONDA 7 DO REDESIGN — Conversas: a "Ficha do contato" ao lado do chat igual
 * ao protótipo v49 (Conversas.dc.html).
 *
 * Desligada: o painel sai com o HTML de sempre, provado por retrato em vários
 * estados (um negócio com campos, vários negócios, sem negócio, recolhido, sem
 * conversa, com e sem o controle de recolher). Os retratos foram gravados no
 * código ANTES da onda 7.
 *
 * Ligada: cabeçalho "Ficha do contato" com a seta que recolhe; identidade com
 * "Ver contato" e "Marcar compromisso"; seção CONTATO (e-mail, origem, tags e
 * "+ Tag"); "Campos do funil" recolhível; negócio único com título e valor na
 * mesma linha; "Personalizar lateral" no fim do painel.
 */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { ConversationWithContact } from "@/hooks/inbox/useConversationsRealtime";
import { modulosPadrao, type ModuloDaLateral } from "@/lib/inbox/modulos-da-lateral";
import { ORIGENS_DE_CONTATO } from "@/lib/contacts/origens";
import { ProvedorDoRedesign } from "@/lib/redesign/contexto";
import { iniciaisDoNome } from "@/lib/ui/iniciais";

const ORG = "00000000-0000-4000-8000-0000000007aa";
const CONTATO = "c0000000-0000-4000-8000-000000000007";

const h = vi.hoisted(() => ({
  get: vi.fn(),
  leads: [] as unknown[],
  contato: null as null | Record<string, unknown>,
  contatoFalha: false,
}));

// O bloco "Anotações do cliente" lê a ficha por conta própria nos DOIS modos (é
// função nova, não peça do redesign); aqui o assunto é o que a chave do redesign
// muda, e ele tem teste próprio (`components/inbox/AnotacoesDoCliente.test.tsx`).
vi.mock("@/components/inbox/AnotacoesDoCliente", () => ({ AnotacoesDoCliente: () => null }));
// A ficha do contato tem a própria suíte; aqui só se prova que o painel a monta em modo painel.
vi.mock("@/app/app/contacts/[id]/_client", () => ({
  ContactDetailClient: ({ emPainel }: { emPainel?: boolean }) => (emPainel ? <div data-testid="ficha-em-painel" /> : null),
}));
vi.mock("@/hooks/i18n/useT", () => ({ useT: () => (s: string) => s }));
vi.mock("@/hooks/auth/AuthProvider", () => ({
  useAuth: () => ({
    user: { id: "u-eu", role: "manager", support: null, is_platform_admin: false },
    activeOrg: { orgId: ORG, name: "Org", role: "manager" },
  }),
  usePermission: () => true,
  useActiveOrg: () => ({ orgId: ORG, name: "Org", role: "manager", country: "BR", currency: "BRL" }),
}));
vi.mock("@/lib/api/client", () => ({
  apiClient: { get: (...a: unknown[]) => h.get(...a), patch: vi.fn(), post: vi.fn() },
}));
vi.mock("@/components/feedback/ApiErrorToast", () => ({ showApiError: vi.fn() }));
vi.mock("next/navigation", () => ({
  usePathname: () => "/app/inbox",
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock("sonner", () => ({ toast: { error: vi.fn(), success: vi.fn(), warning: vi.fn() } }));
vi.mock("@/hooks/pipelines/useDefaultPipeline", () => ({
  useDefaultPipeline: () => ({ data: null, isError: false, isLoading: false }),
}));
vi.mock("@/hooks/inbox/useConversationTags", () => ({
  useUpdateConversationTags: () => ({ mutate: vi.fn(), isPending: false }),
  useConversationTagVocabulary: () => ({ data: [] }),
}));
vi.mock("@/hooks/contacts/useContactTagVocabulary", () => ({ useContactTagVocabulary: () => ({ data: [] }) }));
vi.mock("@/hooks/contacts/useUpdateContact", () => ({ useUpdateContact: () => ({ mutate: vi.fn(), isPending: false }) }));
vi.mock("@/components/contacts/RoteirosDoContato", () => ({ RoteirosDoContato: () => null }));
vi.mock("@/components/contacts/CartaoDaCarteira", () => ({
  CartaoDaCarteira: () => <div data-testid="carteira-do-contato" />,
}));
vi.mock("@/components/contacts/UltimasCompras", () => ({ UltimasComprasDoContato: () => null }));
vi.mock("@/components/inbox/FollowupDoContato", () => ({ FollowupDoContato: () => null }));
vi.mock("@/components/inbox/TarefasDaDemanda", () => ({ TarefasDaDemanda: () => null }));
vi.mock("@/components/inbox/AcervoSearch", () => ({ AcervoSearch: () => <div data-testid="acervo" /> }));
vi.mock("@/components/inbox/AnuncioDoContato", () => ({ AnuncioDoContato: () => null }));

import { CRMSidePanel } from "@/components/inbox/CRMSidePanel";

const conversa = {
  id: "cv-7",
  organization_id: ORG,
  contact_id: CONTATO,
  channel_session_id: "cs-1",
  status: "open",
  tags: [],
  assigned_to_user_id: null,
  bot_silenced_until: null,
  service_revision: 1,
  current_demanda_id: null,
  last_inbound_at: "2026-09-15T12:00:00Z",
  unread_count_for_assignee: 0,
  channel_sessions: null,
  contacts: {
    id: CONTATO,
    display_name: "Clínica Bem Estar",
    name: null,
    phone_number: "553133449087",
    tags: ["vip", "ortodontia"],
    is_anonymized: false,
  },
} as unknown as ConversationWithContact;

const NEGOCIO = {
  id: "ld-1",
  title: "Implantação",
  status: "open",
  value_cents: 990000,
  currency: "BRL",
  updated_at: "2026-09-15T12:00:00Z",
  pipeline_id: "pp-1",
  custom_fields: { utm_source: "google" },
  field_defs: [
    { key: "utm_source", label: "utm_source", type: "text" },
    { key: "utm_medium", label: "utm_medium", type: "text" },
  ],
  funil_nome: "Vendas",
  etapa_nome: "Negociação",
  tags: [],
  stage_id: "st-2",
  etapas_do_funil: [
    { id: "st-1", name: "Novo contato", is_won: false, is_lost: false },
    { id: "st-2", name: "Negociação", is_won: false, is_lost: false },
  ],
  motivos_de_perda: [],
  atalhos: [],
};
const NEGOCIO_2 = { ...NEGOCIO, id: "ld-2", title: "Renovação", value_cents: 240000, field_defs: [], custom_fields: {} };

beforeEach(() => {
  vi.clearAllMocks();
  h.leads = [];
  h.contato = null;
  h.contatoFalha = false;
  h.get.mockImplementation(async (url?: string) => {
    const u = url ?? "";
    if (u.includes("crm-summary")) {
      return { data: { leads: h.leads, orders: [], activities: [], demandas: [], fatos: [], historico: [] } };
    }
    if (u === `/api/v1/contacts/${CONTATO}`) {
      if (h.contatoFalha) throw new Error("falhou");
      return { data: h.contato ?? {}, meta: {} };
    }
    return { data: [] };
  });
});
afterEach(() => cleanup());

function montar(
  ligado: boolean,
  opcoes: {
    conversa?: ConversationWithContact | null;
    recolhido?: boolean;
    comControle?: boolean;
    modulos?: ModuloDaLateral[];
  } = {},
) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const comControle = opcoes.comControle ?? true;
  return render(
    <QueryClientProvider client={qc}>
      <ProvedorDoRedesign ligado={ligado}>
        <CRMSidePanel
          conversation={opcoes.conversa === undefined ? conversa : opcoes.conversa}
          recolhido={opcoes.recolhido}
          onAlternarRecolhido={comControle ? () => {} : undefined}
          modulosIniciais={opcoes.modulos}
        />
      </ProvedorDoRedesign>
    </QueryClientProvider>,
  );
}

async function carregado() {
  await waitFor(() => expect(screen.queryAllByTestId("inbox-pedidos").length).toBe(1));
  await waitFor(() => expect(document.querySelector(".animate-pulse")).toBeNull());
}

describe("onda 7 — Conversas, chave DESLIGADA: o HTML de sempre", () => {
  it("um negócio com campos do funil", async () => {
    h.leads = [NEGOCIO];
    const { container } = montar(false);
    await carregado();
    await screen.findByTestId("inbox-lead-unico");
    expect(container.innerHTML).toMatchSnapshot();
  });

  it("vários negócios", async () => {
    h.leads = [NEGOCIO, NEGOCIO_2];
    const { container } = montar(false);
    await carregado();
    await screen.findByTestId("inbox-lead-ld-2");
    expect(container.innerHTML).toMatchSnapshot();
  });

  it("sem negócio e sem o controle de recolher (Sheet do celular)", async () => {
    const { container } = montar(false, { comControle: false });
    await carregado();
    expect(container.innerHTML).toMatchSnapshot();
  });

  it("recolhido", () => {
    const { container } = montar(false, { recolhido: true });
    expect(container.innerHTML).toMatchSnapshot();
  });

  it("sem conversa", () => {
    const { container } = montar(false, { conversa: null });
    expect(container.innerHTML).toMatchSnapshot();
  });

  it("não lê a ficha do contato (nenhuma requisição nova)", async () => {
    montar(false);
    await carregado();
    expect(h.get.mock.calls.map((c) => c[0])).not.toContain(`/api/v1/contacts/${CONTATO}`);
  });
});

describe("onda 7 — Conversas, chave LIGADA: a ficha do protótipo", () => {
  it("cabeçalho 'Ficha do contato' com a seta que recolhe", async () => {
    montar(true);
    await carregado();
    const topo = screen.getByTestId("inbox-cabecalho-do-painel");
    expect(topo.textContent).toContain("Ficha do contato");
    const recolher = within(topo).getByRole("button", { name: "Recolher painel do contato" });
    expect(recolher).toHaveAttribute("aria-expanded", "true");
    expect(recolher.textContent).toBe("");
    // A engrenagem saiu do topo e foi para o fim do painel, com texto.
    expect(within(topo).queryByRole("button", { name: "Personalizar lateral" })).toBeNull();
    const rodape = document.querySelector('[data-rd-chat="ficha-rodape"]');
    expect(rodape).not.toBeNull();
    expect(within(rodape as HTMLElement).getByRole("button", { name: "Personalizar lateral" }).textContent).toContain(
      "Personalizar lateral",
    );
  });

  it("recolhido: só a seta de expandir", () => {
    montar(true, { recolhido: true });
    const botao = screen.getByRole("button", { name: "Expandir painel do contato" });
    expect(botao).toHaveAttribute("aria-expanded", "false");
    expect(botao.textContent).toBe("");
  });

  it("identidade: avatar, nome, telefone e os dois botões na ordem do protótipo", async () => {
    montar(true);
    await carregado();
    // Desde o #5472 a identidade (avatar, nome, telefone) mora no topo fixo e as
    // ações ficam no cartão do módulo "Contato".
    const cartao = document.querySelector('[data-rd-chat="contato-cartao"]') as HTMLElement;
    expect(cartao.closest('[data-rd-chat="ficha-fixo"]')).not.toBeNull();
    expect(cartao.querySelector('[data-rd-chat="contato-avatar"]')?.textContent).toBe(iniciaisDoNome("Clínica Bem Estar"));
    expect(cartao.textContent).toContain("Clínica Bem Estar");
    const acoes = document.querySelector('[data-rd-chat="contato-acoes"]') as HTMLElement;
    expect(document.querySelectorAll('[data-rd-chat="contato-avatar"]')).toHaveLength(1);
    const rotulos = [...acoes.querySelectorAll("a, button")].map((el) => el.textContent?.trim());
    expect(rotulos.slice(0, 2)).toEqual(["Ver contato", "Marcar compromisso"]);
    // Patch 2.10.x: "Ver contato" abre a ficha num painel dentro do Chat, e o
    // link para a página inteira mora no painel.
    expect(within(acoes).queryByRole("link", { name: "Ver contato" })).toBeNull();
    await userEvent.click(within(acoes).getByRole("button", { name: "Ver contato" }));
    const painel = await screen.findByTestId("painel-do-contato");
    expect(within(painel).getByTestId("painel-do-contato-link")).toHaveAttribute(
      "href",
      `/app/contacts/${CONTATO}`,
    );
    expect(painel.getAttribute("data-rd-chat")).toBe("contato-painel");
    expect(await within(painel).findByTestId("ficha-em-painel")).toBeTruthy();
    await userEvent.keyboard("{Escape}");
    // "Novo negócio" foi para a seção dos negócios (visível por padrão).
    expect(within(acoes).queryByRole("button", { name: "Novo negócio" })).toBeNull();
    expect(within(screen.getByTestId("inbox-campos-lead")).getByRole("button", { name: "Novo negócio" })).toBeTruthy();
  });

  it("seção CONTATO com e-mail, origem, tags e '+ Tag'", async () => {
    h.contato = { email: "contato@clinicabemestar.com.br", source: "meta_ads" };
    montar(true);
    await carregado();
    const secao = await waitFor(() => {
      const el = document.querySelector('[data-rd-chat="contato-dados"]') as HTMLElement | null;
      expect(el?.textContent).toContain("contato@clinicabemestar.com.br");
      return el!;
    });
    expect(secao.querySelector("h3")?.textContent).toBe("Contato");
    expect(secao.textContent).toContain("Entrou por");
    expect(secao.textContent).toContain("Anúncio da Meta");
    expect(secao.textContent).toContain("vip");
    expect(secao.textContent).toContain("ortodontia");
    const mais = within(secao).getByRole("button", { name: "+ Tag" });
    // O módulo separado de tags não desenha nada: as tags moram aqui.
    expect(screen.getByTestId("inbox-tags-do-contato").children).toHaveLength(0);
    await userEvent.setup().click(mais);
    expect(mais).toHaveAttribute("aria-pressed", "true");
  });

  it("leitura da ficha falhou: as linhas somem, as tags ficam", async () => {
    h.contatoFalha = true;
    montar(true);
    await carregado();
    const secao = document.querySelector('[data-rd-chat="contato-dados"]') as HTMLElement;
    expect(secao.textContent).not.toContain("E-mail");
    expect(within(secao).getByRole("button", { name: "+ Tag" })).toBeTruthy();
  });

  it("tags do contato ocultas no Personalizar: sem '+ Tag' na seção CONTATO", async () => {
    const modulos = modulosPadrao().map((m) => (m.id === "tags-do-contato" ? { ...m, visivel: false } : m));
    montar(true, { modulos });
    await carregado();
    const secao = document.querySelector('[data-rd-chat="contato-dados"]');
    expect(secao ? within(secao as HTMLElement).queryByRole("button", { name: "+ Tag" }) : null).toBeNull();
  });

  it("contato oculto no Personalizar: o bloco de tags desenha como antes", async () => {
    const modulos = modulosPadrao().map((m) => (m.id === "contato" ? { ...m, visivel: false } : m));
    montar(true, { modulos });
    await carregado();
    expect(within(screen.getByTestId("inbox-tags-do-contato")).getByRole("button", { name: /Tags do contato/ })).toBeTruthy();
  });

  it("negócios ocultos: 'Novo negócio' volta para a identidade", async () => {
    const modulos = modulosPadrao().map((m) => (m.id === "leads" ? { ...m, visivel: false } : m));
    montar(true, { modulos });
    await carregado();
    const acoes = document.querySelector('[data-rd-chat="contato-acoes"]') as HTMLElement;
    expect(within(acoes).getByRole("button", { name: "Novo negócio" })).toBeTruthy();
  });

  it("negócio único: título e valor na mesma linha; utm dentro de 'Campos do funil' recolhível", async () => {
    h.leads = [NEGOCIO];
    montar(true);
    await carregado();
    const unico = await screen.findByTestId("inbox-lead-unico");
    const linha = unico.querySelector('[data-rd-chat="negocio-linha"]') as HTMLElement;
    expect(linha.textContent).toContain("Implantação");
    expect(within(linha).getByTestId("inbox-lead-unico-valor").textContent).toContain("9.900");
    expect(unico.textContent).toContain("Vendas · Negociação");

    const campos = document.querySelector('[data-rd-chat="campos-do-funil"]') as HTMLDetailsElement;
    expect(campos.tagName).toBe("DETAILS");
    expect(campos.open).toBe(false);
    expect(campos.querySelector("summary")?.textContent).toContain("Campos do funil");
    expect(campos.textContent).toContain("utm_source");
    expect(within(campos).getByRole("button", { name: "Salvar", hidden: true })).toBeTruthy();
  });

  it("funil sem campos extras: nada de 'Campos do funil' vazio", async () => {
    h.leads = [NEGOCIO_2];
    montar(true);
    await carregado();
    await screen.findByTestId("inbox-lead-unico");
    expect(document.querySelector('[data-rd-chat="campos-do-funil"]')).toBeNull();
  });

  it.each(ORIGENS_DE_CONTATO.map((o) => [o.value, o.label] as const))(
    "'Entrou por' com a origem %s fala como a lista de origens (%s)",
    async (valor, rotulo) => {
      h.contato = { email: null, source: valor };
      montar(true);
      await carregado();
      await waitFor(() =>
        expect(document.querySelector('[data-rd-chat="contato-dados"]')?.textContent).toContain(rotulo),
      );
    },
  );

  it("origem desconhecida aparece como está", async () => {
    h.contato = { email: null, source: "indicacao" };
    montar(true);
    await carregado();
    await waitFor(() =>
      expect(document.querySelector('[data-rd-chat="contato-dados"]')?.textContent).toContain("indicacao"),
    );
  });

  it("anonimizado: sem e-mail nem leitura da ficha", async () => {
    h.contato = { email: "x@y.com", source: "manual" };
    const anon = { ...conversa, contacts: { ...conversa.contacts!, is_anonymized: true } } as ConversationWithContact;
    montar(true, { conversa: anon });
    await carregado();
    expect(h.get.mock.calls.map((c) => c[0])).not.toContain(`/api/v1/contacts/${CONTATO}`);
    expect(document.body.textContent).not.toContain("x@y.com");
  });
});
