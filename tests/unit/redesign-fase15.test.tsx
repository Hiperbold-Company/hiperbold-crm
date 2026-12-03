// @vitest-environment jsdom
/**
 * FASE 15 DO DESIGN — as funções do oficial 1.131/1.132 no visual v2.
 *
 * - Etiqueta para contato novo: interruptor + seletor das etiquetas que existem
 *   (normalizadas, em ordem alfabética), "(fora da lista)" para a gravada que
 *   não está nelas, aviso quando não há etiqueta; marca `data-rd-ajustes="secao"`
 *   só com a chave ligada.
 * - Prazo dos gatilhos de tempo: Horas | Dias só no silêncio do cliente, sufixo
 *   "dias" nas outras direções; marca `data-rd-regras="unidade"` só ligada.
 * - Gaveta de filtros do celular: com `marcas`, o botão, o selo do número e a
 *   gaveta ganham as marcas, e o nome acessível segue "Filtros (N)".
 *
 * O editor de agente tem os casos em `AgentForm.modo-simples.test.tsx`. jsdom
 * não pinta: isto prova marcação e comportamento, não aparência.
 */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import "@testing-library/jest-dom/vitest";

const acao = vi.hoisted(() => ({ definir: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }) }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock("@/app/actions/settings/definirTagDeContatoNovo", () => ({ definirTagDeContatoNovo: acao.definir }));

import { PrazoDoGatilhoDeTempo } from "@/app/app/webhooks/_components/PrazoDoGatilhoDeTempo";
import { TagDeContatoNovoForm, opcoesDeEtiqueta } from "@/app/app/settings/tags/_tag-de-contato-novo-form";
import { FiltrosNoCelular } from "@/components/shell/FiltrosNoCelular";
import { GATILHO_ETAPA_PARADA, GATILHO_SILENCIO } from "@/lib/automation/gatilhos-de-tempo";
import { ProvedorDoRedesign } from "@/lib/redesign/contexto";

function comChave(ligado: boolean, ui: ReactNode) {
  return render(<ProvedorDoRedesign ligado={ligado}>{ui}</ProvedorDoRedesign>);
}

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("fase 15 — etiqueta para contato novo", () => {
  it("as opções são as etiquetas normalizadas, sem repetição, em ordem alfabética", () => {
    expect(opcoesDeEtiqueta(["VIP", " novo ", "vip", "", "Atacado"])).toEqual(["atacado", "novo", "vip"]);
  });

  it("desligada de fábrica: interruptor desligado, sem seletor, salvar grava vazio", async () => {
    acao.definir.mockResolvedValue({ ok: true, tag: null });
    const { container } = comChave(false, <TagDeContatoNovoForm tag={null} etiquetas={["vip"]} idioma="pt-BR" />);
    expect(screen.getByRole("switch")).toHaveAttribute("aria-checked", "false");
    expect(screen.queryByLabelText("Etiqueta")).not.toBeInTheDocument();
    expect(container.querySelector("[data-rd-ajustes]")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Salvar" }));
    await vi.waitFor(() => expect(acao.definir).toHaveBeenCalledWith({ tag: "" }));
  });

  it("ligar sem escolher trava o Salvar; a gravada fora da lista aparece marcada", () => {
    comChave(false, <TagDeContatoNovoForm tag={null} etiquetas={["vip"]} idioma="pt-BR" />);
    fireEvent.click(screen.getByRole("switch"));
    expect(screen.getByLabelText("Etiqueta")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Salvar" })).toBeDisabled();
    cleanup();

    comChave(false, <TagDeContatoNovoForm tag="Da-API" etiquetas={["vip"]} idioma="pt-BR" />);
    expect(screen.getByRole("switch")).toHaveAttribute("aria-checked", "true");
    expect(screen.getByLabelText("Etiqueta")).toHaveTextContent("da-api (fora da lista)");
    expect(screen.getByRole("button", { name: "Salvar" })).toBeEnabled();
  });

  it("sem etiquetas na organização, o aviso no lugar do seletor", () => {
    comChave(false, <TagDeContatoNovoForm tag={null} etiquetas={[]} idioma="pt-BR" />);
    fireEvent.click(screen.getByRole("switch"));
    expect(screen.getByText("Crie uma etiqueta primeiro, no botão Nova etiqueta.")).toBeInTheDocument();
    expect(screen.queryByLabelText("Etiqueta")).not.toBeInTheDocument();
  });

  it("leitura das etiquetas falhou: o seletor diz que não carregou, não manda criar", () => {
    comChave(false, <TagDeContatoNovoForm tag={null} etiquetas={[]} etiquetasFalharam idioma="pt-BR" />);
    fireEvent.click(screen.getByRole("switch"));
    expect(screen.getByRole("alert")).toHaveTextContent("Não foi possível carregar as etiquetas agora.");
    expect(screen.queryByText("Crie uma etiqueta primeiro, no botão Nova etiqueta.")).not.toBeInTheDocument();
  });

  it("ligado o redesign, o cartão herda a seção dos ajustes", () => {
    const { container } = comChave(true, <TagDeContatoNovoForm tag={null} etiquetas={[]} idioma="pt-BR" />);
    expect(container.querySelector('[data-rd-ajustes="secao"]')).not.toBeNull();
  });
});

describe("fase 15 — prazo dos gatilhos de tempo", () => {
  function prazo(props: Partial<Parameters<typeof PrazoDoGatilhoDeTempo>[0]> = {}) {
    return (
      <PrazoDoGatilhoDeTempo
        id="prazo"
        evento={GATILHO_SILENCIO}
        direcao="do_cliente"
        valor="24"
        unidade="horas"
        onChange={() => {}}
        {...props}
      />
    );
  }

  it("silêncio do cliente: seletor Horas | Dias com a ajuda das horas", () => {
    const { container } = comChave(false, prazo());
    expect(screen.getByRole("group", { name: "Unidade" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Horas" })).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByText("De 12 a 72 horas, contadas da última mensagem do cliente.")).toBeInTheDocument();
    expect(container.querySelector("[data-rd-regras]")).toBeNull();
  });

  it("trocar a unidade converte o número: 24 horas → 1 dia, com o aviso", () => {
    const onChange = vi.fn();
    const { rerender } = comChave(false, prazo({ onChange }));
    fireEvent.click(screen.getByRole("button", { name: "Dias" }));
    expect(onChange).toHaveBeenCalledWith({ valor: "1", unidade: "dias" });
    rerender(<ProvedorDoRedesign ligado={false}>{prazo({ onChange, valor: "1", unidade: "dias" })}</ProvedorDoRedesign>);
    expect(screen.getByRole("status")).toHaveTextContent("Convertido para dias, arredondando para cima.");
  });

  it("dias → horas multiplica por 24", () => {
    const onChange = vi.fn();
    comChave(false, prazo({ onChange, valor: "2", unidade: "dias" }));
    fireEvent.click(screen.getByRole("button", { name: "Horas" }));
    expect(onChange).toHaveBeenCalledWith({ valor: "48", unidade: "horas" });
  });

  it("equipe e etapa parada: sem seletor, sufixo fixo dias", () => {
    comChave(false, prazo({ direcao: "da_equipe", unidade: "dias", valor: "3" }));
    expect(screen.queryByRole("group", { name: "Unidade" })).not.toBeInTheDocument();
    expect(screen.getByText("dias")).toBeInTheDocument();
    cleanup();
    comChave(false, prazo({ evento: GATILHO_ETAPA_PARADA, unidade: "dias", valor: "3" }));
    expect(screen.queryByRole("group", { name: "Unidade" })).not.toBeInTheDocument();
  });

  it("aviso da conversão quando a direção trocou com o prazo em horas", () => {
    comChave(false, prazo({ direcao: "da_equipe", unidade: "dias", valor: "1", convertido: true }));
    expect(screen.getByRole("status")).toHaveTextContent("Nessa direção, o prazo só conta em dias.");
  });

  it("ligado o redesign, o seletor leva a marca do segmentado", () => {
    comChave(true, prazo());
    expect(screen.getByRole("group", { name: "Unidade" })).toHaveAttribute("data-rd-regras", "unidade");
  });
});

describe("fase 15 — gaveta de filtros do celular com as marcas do Inbox", () => {
  function simularCelular() {
    window.matchMedia = vi.fn().mockImplementation((q: string) => ({
      matches: q === "(max-width: 767px)",
      media: q,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    })) as unknown as typeof window.matchMedia;
  }

  it("botão, selo do número e gaveta marcados; nome acessível segue Filtros (N)", () => {
    simularCelular();
    render(
      <FiltrosNoCelular
        ativos={2}
        marcas={{
          botao: { "data-rd-chat": "abrir-filtros" },
          contador: { "data-rd-chat": "abrir-filtros-n" },
          gaveta: { "data-rd-chat": "gaveta" },
        }}
      >
        <button>Filtro A</button>
      </FiltrosNoCelular>,
    );
    const botao = screen.getByRole("button", { name: "Filtros (2)" });
    expect(botao).toHaveAttribute("data-rd-chat", "abrir-filtros");
    expect(botao.querySelector('[data-rd-chat="abrir-filtros-n"]')).toHaveTextContent("2");
    fireEvent.click(botao);
    expect(document.querySelector('[data-rd-chat="gaveta"]')).not.toBeNull();
  });

  it("sem marcas, o DOM de sempre: número no rótulo, sem selo", () => {
    simularCelular();
    render(
      <FiltrosNoCelular ativos={2}>
        <button>Filtro A</button>
      </FiltrosNoCelular>,
    );
    const botao = screen.getByRole("button", { name: /Filtros \(2\)/ });
    expect(botao).not.toHaveAttribute("aria-label");
    expect(botao.querySelector("[data-rd-chat]")).toBeNull();
  });
});
