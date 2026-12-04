import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * O aviso do Chat: "Você está respondendo pela conexão <nome>" quando a conversa
 * aberta NÃO está numa conexão vinculada a quem vê; e, no modo "só a conexão
 * própria", o motivo que trava a resposta (16/11/2026).
 */
const minhas = vi.hoisted(() => ({ valor: undefined as unknown }));
vi.mock("@/hooks/inbox/useMinhasConexoes", () => ({ useMinhasConexoes: () => minhas.valor }));
vi.mock("@/hooks/channels/useChannelSessions", () => ({
  useChannelSessions: () => ({
    data: [
      { id: "sess-rosana", display_name: "Rosana Comercial", phone_number: "551100", status: "WORKING" },
      { id: "sess-ingrid", display_name: "Ingrid Müller", phone_number: "551101", status: "WORKING" },
      { id: "sess-geral", display_name: "Número geral", phone_number: "551102", status: "WORKING" },
    ],
  }),
}));

// QUEBRA 2 (fase 0 de várias conexões, 03/12/2026): a saída da caixa travada.
const onde = vi.hoisted(() => ({ valor: undefined as unknown, pedidos: [] as Array<[string, boolean]> }));
vi.mock("@/hooks/inbox/useOndeResponder", () => ({
  useOndeResponder: (id: string, ligado: boolean) => {
    onde.pedidos.push([id, ligado]);
    return { data: ligado ? onde.valor : undefined };
  },
}));
const continuar = vi.hoisted(() => ({ mutate: vi.fn(), isPending: false }));
vi.mock("@/hooks/inbox/useContinuarPorOutroNumero", () => ({
  useContinuarPorOutroNumero: () => continuar,
}));

import { AvisoDeConexao } from "./AvisoDeConexao";

const ROSANA = "user-rosana";

const deRosana = (restrito = false) => ({
  modo: restrito ? "own_only" : "choose",
  restrito,
  minha_conexao: { id: "sess-rosana", nome: "Rosana Comercial", conectada: true },
  minhas_conexoes_ids: ["sess-rosana"],
  conexao_geral: { id: "sess-geral", nome: "Número geral", conectada: true },
  conexoes_com_responsavel_ids: ["sess-rosana", "sess-ingrid"],
  conversas: [],
  contato_em_conexao_de_outro: false,
  transferido_para_mim: false,
});

const conversa = (sid: string, extra: Record<string, unknown> = {}) => ({
  channel_session_id: sid,
  status: "open",
  assigned_to_user_id: "user-ingrid",
  ...extra,
});

beforeEach(() => {
  minhas.valor = undefined;
  onde.valor = undefined;
  onde.pedidos.length = 0;
  continuar.mutate.mockReset();
  continuar.isPending = false;
});

describe("AvisoDeConexao", () => {
  it("conversa na conexão da colega → avisa com o NOME da conexão", () => {
    minhas.valor = deRosana();
    render(<AvisoDeConexao conversa={conversa("sess-ingrid")} userId={ROSANA} />);
    const aviso = screen.getByTestId("aviso-de-conexao");
    expect(aviso.textContent).toContain("Você está respondendo pela conexão");
    expect(aviso.textContent).toContain("Ingrid Müller");
  });

  it("conversa na minha conexão → nada", () => {
    minhas.valor = deRosana();
    render(<AvisoDeConexao conversa={conversa("sess-rosana")} userId={ROSANA} />);
    expect(screen.queryByTestId("aviso-de-conexao")).toBeNull();
  });

  it("quem não tem conexão vinculada (ou leitura que falhou) → nada", () => {
    render(<AvisoDeConexao conversa={conversa("sess-ingrid")} userId={ROSANA} />);
    expect(screen.queryByTestId("aviso-de-conexao")).toBeNull();
    minhas.valor = { ...deRosana(), minha_conexao: null, minhas_conexoes_ids: [] };
    render(<AvisoDeConexao conversa={conversa("sess-geral")} userId={ROSANA} />);
    expect(screen.queryByTestId("aviso-de-conexao")).toBeNull();
  });

  it("⭐ sem número próprio, conversa no número de outra pessoa → avisa por qual número sai (decisão de 03/12)", () => {
    minhas.valor = { ...deRosana(), minha_conexao: null, minhas_conexoes_ids: [] };
    render(<AvisoDeConexao conversa={conversa("sess-ingrid")} userId={ROSANA} />);
    expect(screen.getByTestId("aviso-de-conexao").textContent).toContain("Ingrid Müller");
  });

  it("sem número próprio, número geral → nada", () => {
    minhas.valor = { ...deRosana(), minha_conexao: null, minhas_conexoes_ids: [] };
    render(<AvisoDeConexao conversa={conversa("sess-geral")} userId={ROSANA} />);
    expect(screen.queryByTestId("aviso-de-conexao")).toBeNull();
  });

  describe("modo 'só a conexão própria'", () => {
    it("conversa na conexão da colega → mostra o motivo do bloqueio", () => {
      minhas.valor = deRosana(true);
      render(<AvisoDeConexao conversa={conversa("sess-ingrid")} userId={ROSANA} />);
      expect(screen.getByTestId("aviso-de-conexao-bloqueio").textContent).toContain("só responde pela sua conexão");
    });

    it("com número próprio conectado, a transferência não libera (a guarda do número decide)", () => {
      minhas.valor = deRosana(true);
      render(<AvisoDeConexao conversa={conversa("sess-ingrid", { assigned_to_user_id: ROSANA })} userId={ROSANA} />);
      expect(screen.getByTestId("aviso-de-conexao-bloqueio")).toBeInTheDocument();
    });

    it("sem número próprio conectado, conversa ABERTA atribuída a mim (transferida) → não bloqueia", () => {
      minhas.valor = {
        ...deRosana(true),
        minha_conexao: { id: "sess-rosana", nome: "Rosana Comercial", conectada: false },
      };
      render(<AvisoDeConexao conversa={conversa("sess-ingrid", { assigned_to_user_id: ROSANA })} userId={ROSANA} />);
      expect(screen.queryByTestId("aviso-de-conexao-bloqueio")).toBeNull();
      expect(screen.getByTestId("aviso-de-conexao")).toBeInTheDocument();
    });

    it("número geral → não bloqueia", () => {
      minhas.valor = deRosana(true);
      render(<AvisoDeConexao conversa={conversa("sess-geral")} userId={ROSANA} />);
      expect(screen.queryByTestId("aviso-de-conexao-bloqueio")).toBeNull();
    });
  });
  describe("a saída da caixa travada (QUEBRA 2)", () => {
    const transferida = conversa("sess-ingrid", { id: "conv-sdr", assigned_to_user_id: ROSANA });
    const renderizar = (onAbrirConversa = vi.fn()) => {
      render(
        <AvisoDeConexao
          conversa={transferida}
          userId={ROSANA}
          contactId="contato-1"
          onAbrirConversa={onAbrirConversa}
        />,
      );
      return onAbrirConversa;
    };

    it("⭐ conversa que continua no meu número (encerrada): botão reabre por ela e abre a conversa", () => {
      minhas.valor = deRosana(true);
      onde.valor = {
        continua: { id: "conv-a", nome: "Rosana", propria: true, channel_session_id: "sess-rosana" },
        meu_numero: null,
      };
      const onAbrir = renderizar();
      const faixa = screen.getByTestId("onde-responder");
      expect(faixa.textContent).toContain("continua no seu número");
      fireEvent.click(screen.getByTestId("btn-abrir-conversa-que-continua"));
      expect(continuar.mutate).toHaveBeenCalledTimes(1);
      const [args, opcoes] = continuar.mutate.mock.calls[0]!;
      expect(args).toEqual({ contact_id: "contato-1", channel_session_id: "sess-rosana" });
      opcoes.onSuccess("conv-a");
      expect(onAbrir).toHaveBeenCalledWith("conv-a");
    });

    it("⭐ conversa que continua SEM dono (a IA atende): o botão diz que assume", () => {
      minhas.valor = deRosana(true);
      onde.valor = {
        continua: { id: "conv-a", nome: null, propria: true, channel_session_id: "sess-rosana" },
        meu_numero: null,
      };
      renderizar();
      const botao = screen.getByTestId("btn-abrir-conversa-que-continua");
      expect(botao.textContent).toBe("Assumir e abrir no meu número");
      fireEvent.click(botao);
      expect(continuar.mutate.mock.calls[0]![0]).toEqual({ contact_id: "contato-1", channel_session_id: "sess-rosana" });
    });

    it("conversa que continua já minha: o botão só abre", () => {
      minhas.valor = deRosana(true);
      onde.valor = {
        continua: { id: "conv-a", nome: "Rosana", propria: true, channel_session_id: "sess-rosana" },
        meu_numero: null,
      };
      renderizar();
      expect(screen.getByTestId("btn-abrir-conversa-que-continua").textContent).toBe(
        "Abrir a conversa no meu número",
      );
    });

    it("⭐ conversa que continua com outro atendente: nomeia quem, sem botão de tomar", () => {
      minhas.valor = deRosana(true);
      onde.valor = {
        continua: { id: "conv-a", nome: "Ingrid", propria: false, channel_session_id: "sess-rosana" },
        meu_numero: null,
      };
      renderizar();
      expect(screen.getByTestId("onde-responder").textContent).toContain("Ingrid");
      expect(screen.queryByTestId("btn-abrir-conversa-que-continua")).toBeNull();
      expect(screen.queryByTestId("btn-continuar-pelo-meu-numero")).toBeNull();
    });

    it("⭐ sem conversa que continua: botão continua pelo meu número", () => {
      minhas.valor = deRosana(true);
      onde.valor = {
        continua: null,
        meu_numero: { channel_session_id: "sess-rosana", display_name: "Rosana Comercial", phone_number: "551100" },
      };
      const onAbrir = renderizar();
      fireEvent.click(screen.getByTestId("btn-continuar-pelo-meu-numero"));
      const [args, opcoes] = continuar.mutate.mock.calls[0]!;
      expect(args).toEqual({ contact_id: "contato-1", channel_session_id: "sess-rosana" });
      opcoes.onSuccess("conv-nova");
      expect(onAbrir).toHaveBeenCalledWith("conv-nova");
    });

    it("nada a apontar: só o motivo do bloqueio, sem faixa", () => {
      minhas.valor = deRosana(true);
      onde.valor = { continua: null, meu_numero: null };
      renderizar();
      expect(screen.getByTestId("aviso-de-conexao-bloqueio")).toBeInTheDocument();
      expect(screen.queryByTestId("onde-responder")).toBeNull();
    });

    it("⭐ só pergunta quando trava E tenho número conectado", () => {
      // Sem trava (modo "Escolher"): não pergunta.
      minhas.valor = deRosana(false);
      renderizar();
      expect(onde.pedidos.some(([, ligado]) => ligado)).toBe(false);
    });

    it("sem número próprio conectado: não pergunta (a transferência libera, ou o 403 decide)", () => {
      minhas.valor = {
        ...deRosana(true),
        minha_conexao: { id: "sess-rosana", nome: "Rosana Comercial", conectada: false },
      };
      render(<AvisoDeConexao conversa={conversa("sess-ingrid")} userId={ROSANA} contactId="contato-1" />);
      expect(onde.pedidos.some(([, ligado]) => ligado)).toBe(false);
      expect(screen.queryByTestId("onde-responder")).toBeNull();
    });

    it("enquanto continua, o botão fica desabilitado", () => {
      minhas.valor = deRosana(true);
      continuar.isPending = true;
      onde.valor = {
        continua: { id: "conv-a", nome: null, propria: true, channel_session_id: "sess-rosana" },
        meu_numero: null,
      };
      renderizar();
      expect(screen.getByTestId("btn-abrir-conversa-que-continua")).toBeDisabled();
    });
  });
});
