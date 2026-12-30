import { forwardRef, useImperativeHandle, useState } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * RESPONDER SEM SAIR DO FUNIL: o gesto do cartão, a escolha de conexão que vem
 * antes, e a janela que não perde o que foi digitado.
 */
const m = vi.hoisted(() => ({
  push: vi.fn(),
  lida: vi.fn(),
  get: vi.fn(),
  opcoes: {} as Record<string, unknown>,
  permite: true,
  composer: {} as Record<string, unknown>,
  /** O texto do modo fechado, que o campo real entrega junto do rascunho. */
  outroModo: undefined as { texto: string; mencoes: never[] } | undefined,
}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: m.push }) }));
vi.mock("sonner", () => ({ toast: { error: vi.fn(), success: vi.fn(), info: vi.fn() } }));
vi.mock("@/hooks/auth/AuthProvider", () => ({
  useAuth: () => ({ user: { id: "eu" }, activeOrg: { orgId: "org-1", role: "agent" } }),
  usePermission: () => m.permite,
}));
vi.mock("@/lib/api/client", () => ({ apiClient: { get: m.get, post: vi.fn() } }));
vi.mock("@/hooks/inbox/useMarkAsRead", () => ({ useMarkAsRead: (...a: unknown[]) => m.lida(...a) }));
vi.mock("@/hooks/inbox/useParticipantesDaConversa", () => ({ useParticipantesDaConversa: () => ({ data: [] }) }));
vi.mock("@/components/inbox/AvisoDeRitmo", () => ({ AvisoDeRitmo: () => null }));
vi.mock("@/components/inbox/AvisoDeConexao", () => ({
  AvisoDeConexao: () => null,
  useBloqueioPelaConexao: () => null,
}));
vi.mock("@/components/inbox/ChatThread", () => ({
  ChatThread: ({ conversationId }: { conversationId: string }) => <div data-testid="fio">{conversationId}</div>,
}));
// O campo real tem a própria suíte; aqui importa o contrato: o rascunho que ele
// entrega ao sair é o que ele recebe ao voltar.
vi.mock("@/components/inbox/Composer", () => ({
  Composer: forwardRef(function Campo(
    props: { rascunhoGuardado?: { texto: string } | null } & Record<string, unknown>,
    ref,
  ) {
    m.composer = props;
    const [texto, setTexto] = useState(props.rascunhoGuardado?.texto ?? "");
    useImperativeHandle(ref, () => ({
      focus: () => {},
      guardarRascunho: () => ({ texto, arquivos: [], modo: "reply", outroModo: m.outroModo }),
    }));
    return <textarea aria-label="Mensagem" value={texto} onChange={(e) => setTexto(e.target.value)} />;
  }),
}));

import { ConversaSlot } from "@/components/kanban/ConversaSlot";
import { ChatFlutuanteProvider } from "@/components/kanban/chat-flutuante/ChatFlutuante";

const aba = { opener: {} as unknown, location: { href: "" }, close: vi.fn() };
const abrirAba = vi.fn(() => aba);
const livre = {
  modo: "choose",
  restrito: false,
  minha_conexao: null,
  minhas_conexoes_ids: [],
  conexao_geral: null,
  conexoes_com_responsavel_ids: [],
  conversas: [],
  contato_em_conexao_de_outro: false,
  transferido_para_mim: false,
};
const cartao = (id: string) => ({ id, preview: `prévia ${id}`, last_message_at: "2026-12-22T12:00:00Z", unread: 0 });

function montar({ celular = false } = {}) {
  vi.stubGlobal("matchMedia", (q: string) => ({ matches: celular && q.includes("max-width"), addEventListener() {}, removeEventListener() {} }));
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const releu = vi.spyOn(qc, "invalidateQueries");
  render(
    <QueryClientProvider client={qc}>
      <ChatFlutuanteProvider pipelineId="funil-1" assinaHumanos>
        <ConversaSlot conversa={cartao("c-1")} contactId="ct-1" phone="+5581999999999" />
        <ConversaSlot conversa={cartao("c-2")} contactId="ct-2" phone="+5581888888888" />
      </ChatFlutuanteProvider>
    </QueryClientProvider>,
  );
  return { releu };
}
const elo = (id: string) => screen.getByRole("link", { name: new RegExp(`prévia ${id}`) });

beforeEach(() => {
  vi.clearAllMocks();
  m.opcoes = livre;
  m.permite = true;
  m.outroModo = undefined;
  aba.location.href = "";
  m.get.mockImplementation(async (url: string) => ({
    data: {
      id: url.split("/").at(-1),
      status: "open",
      contact_id: "ct",
      last_inbound_at: null,
      unread_count_for_assignee: 3,
      contacts: { id: "ct", name: "Maria", phone_number: "+5581999999999" },
      channel_sessions: { provider: "uazapi", display_name: "Vendas" },
    },
  }));
  vi.stubGlobal("fetch", vi.fn(async () => ({ ok: true, json: async () => ({ data: m.opcoes }) })));
  vi.spyOn(window, "open").mockImplementation(abrirAba as unknown as typeof window.open);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("o clique no cartão", () => {
  it("abre a conversa por cima do quadro, sem navegar nem abrir aba", async () => {
    montar();
    fireEvent.click(elo("c-1"));
    expect(await screen.findByTestId("fio")).toHaveTextContent("c-1");
    expect(screen.getByTestId("chat-flutuante-nome")).toHaveTextContent("Maria");
    expect(abrirAba).not.toHaveBeenCalled();
    expect(m.push).not.toHaveBeenCalled();
    expect(m.composer).toMatchObject({ assinaHumanos: true, janelaFechada: null, blockedReason: null });
  });

  it.each([
    ["Ctrl", (e: HTMLElement) => fireEvent.click(e, { ctrlKey: true })],
    ["⌘", (e: HTMLElement) => fireEvent.click(e, { metaKey: true })],
    ["botão do meio", (e: HTMLElement) => fireEvent(e, new MouseEvent("auxclick", { bubbles: true, cancelable: true, button: 1 }))],
  ])("%s-clique segue abrindo o Chat em outra aba", async (_n, gesto) => {
    montar();
    gesto(elo("c-1"));
    await waitFor(() => expect(aba.location.href).toBe("/app/inbox?id=c-1"));
    expect(screen.queryByTestId("chat-flutuante")).toBeNull();
  });

  it("a escolha de conexão continua vindo ANTES, e a janela abre na escolhida", async () => {
    m.opcoes = {
      ...livre,
      minha_conexao: { id: "s-meu", nome: "Meu número", conectada: true },
      minhas_conexoes_ids: ["s-meu"],
      conversas: [{ conversation_id: "c-9", channel_session_id: "s-outro", conexao_nome: "Recepção", aberta: true }],
    };
    montar();
    fireEvent.click(elo("c-1"));
    fireEvent.click(await screen.findByRole("radio", { name: /Continuar na conexão/ }));
    expect(screen.queryByTestId("chat-flutuante")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Abrir conversa" }));
    expect(await screen.findByTestId("fio")).toHaveTextContent("c-9");
  });
});

describe("a janela", () => {
  it("trocar de conversa e fechar guardam o rascunho de cada uma; fechar relê o quadro", async () => {
    const { releu } = montar();
    fireEvent.click(elo("c-1"));
    fireEvent.change(await screen.findByLabelText("Mensagem"), { target: { value: "oi Maria" } });
    fireEvent.click(elo("c-2"));
    await waitFor(() => expect(screen.getByTestId("fio")).toHaveTextContent("c-2"));
    expect(screen.getByLabelText("Mensagem")).toHaveValue("");
    fireEvent.click(screen.getByTestId("chat-flutuante-fechar"));
    expect(screen.queryByTestId("chat-flutuante")).toBeNull();
    expect(releu).toHaveBeenCalledWith({ queryKey: ["board", "funil-1"] });
    fireEvent.click(elo("c-1"));
    expect(await screen.findByLabelText("Mensagem")).toHaveValue("oi Maria");
  });

  it("a nota interna guardada segura o Esc e volta ao reabrir", async () => {
    m.outroModo = { texto: "segredo", mencoes: [] };
    montar();
    fireEvent.click(elo("c-1"));
    fireEvent.keyDown(await screen.findByLabelText("Mensagem"), { key: "Escape" });
    expect(screen.getByTestId("chat-flutuante")).toBeInTheDocument();
    fireEvent.click(screen.getByTestId("chat-flutuante-fechar"));
    fireEvent.click(elo("c-1"));
    await screen.findByLabelText("Mensagem");
    expect(m.composer).toMatchObject({ rascunhoGuardado: { outroModo: { texto: "segredo" } } });
  });

  it("minimizada: o texto fica, o contador aparece e a conversa não é marcada como lida", async () => {
    montar();
    fireEvent.click(elo("c-1"));
    fireEvent.change(await screen.findByLabelText("Mensagem"), { target: { value: "rascunho" } });
    expect(m.lida).toHaveBeenLastCalledWith("c-1", 3);
    fireEvent.click(screen.getByRole("button", { name: "Minimizar" }));
    expect(m.lida).toHaveBeenLastCalledWith(null, 3);
    const pilula = screen.getByTestId("chat-flutuante-pilula");
    expect(pilula).toHaveTextContent("3");
    fireEvent.click(pilula);
    expect(screen.getByLabelText("Mensagem")).toHaveValue("rascunho");
  });

  it("Esc fecha com o campo vazio, e não fecha com texto", async () => {
    montar();
    fireEvent.click(elo("c-1"));
    const campo = await screen.findByLabelText("Mensagem");
    fireEvent.change(campo, { target: { value: "x" } });
    fireEvent.keyDown(campo, { key: "Escape" });
    expect(screen.getByTestId("chat-flutuante")).toBeInTheDocument();
    fireEvent.change(campo, { target: { value: "" } });
    fireEvent.keyDown(campo, { key: "Escape" });
    expect(screen.queryByTestId("chat-flutuante")).toBeNull();
  });

  it("perfil que não responde: o fio aparece e a resposta fica barrada", async () => {
    m.permite = false;
    montar();
    fireEvent.click(elo("c-1"));
    await screen.findByTestId("fio");
    expect(m.composer.janelaFechada).toMatch(/Seu perfil não responde/);
  });

  it("falha ao carregar: diz e deixa tentar de novo", async () => {
    m.get.mockRejectedValueOnce(new Error("rede"));
    montar();
    fireEvent.click(elo("c-1"));
    expect(await screen.findByText("Não foi possível carregar a conversa.")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Tentar novamente" }));
    expect(await screen.findByTestId("fio")).toBeInTheDocument();
  });

  it("no celular é folha de tela cheia, sem minimizar", async () => {
    montar({ celular: true });
    fireEvent.click(elo("c-1"));
    await screen.findByTestId("fio");
    expect(screen.getByTestId("chat-flutuante")).toHaveAttribute("data-lado", "bottom");
    expect(screen.queryByRole("button", { name: "Minimizar" })).toBeNull();
  });
});
