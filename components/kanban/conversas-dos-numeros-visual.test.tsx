import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { ProvedorDoRedesign } from "@/lib/redesign/contexto";

vi.mock("@/hooks/i18n/useT", () => ({ useT: () => (chave: string) => chave }));
vi.mock("@/hooks/i18n/useLocaleDeData", () => ({ useTagDeIdioma: () => "pt-BR" }));
const carregarMais = vi.hoisted(() => vi.fn());
vi.mock("@/hooks/leads/useConversasDosNumeros", () => ({
  useConversasDosNumeros: () => ({
    isLoading: false,
    isError: false,
    temMais: true,
    carregarMais,
    carregandoMais: false,
    data: {
      data: {
        numeros: [{ contact_id: "c1", nome: "Ana", telefone: "+5535900000000", papel: "relacionado", papel_do_vinculo: null }],
        conversas: [],
        ligacoes: [],
        linha_do_tempo: [
          { tipo: "conversa", id: "v1", contact_id: "c1", nome: "Ana", em: "2026-12-01T10:00:00Z",
            conversa: { id: "v1", contact_id: "c1", previa: "Oi, tudo bem?", ultima_em: "2026-12-01T10:00:00Z", nao_lidas: 0 } },
          { tipo: "ligacao", id: "l1", contact_id: "c1", nome: "Ana", em: "2026-12-01T09:00:00Z",
            ligacao: { id: "l1", contact_id: "c1", direcao: "inbound", atendida: false, em_andamento: false, comecou_em: "2026-12-01T09:00:00Z", duracao_ms: null, motivo_do_fim: null } },
        ],
      },
    },
  }),
}));

import { ConversasDosNumeros } from "./ConversasDosNumeros";

function montar(redesign: boolean) {
  return render(
    <ProvedorDoRedesign ligado={redesign}>
      <ConversasDosNumeros leadId="lead-1" />
    </ProvedorDoRedesign>,
  );
}

afterEach(cleanup);

describe("Conversas dos números — visual", () => {
  it("o link da conversa tem foco visível nos dois visuais", () => {
    for (const rd of [false, true]) {
      montar(rd);
      const link = screen.getByRole("link");
      expect(link.className).toContain("focus-visible:outline-2");
      expect(link.className).toContain("focus-visible:outline-offset-2");
      expect(link.className).toContain("focus-visible:outline-ring");
      cleanup();
    }
  });

  it("Carregar mais usa o Button outline pequeno de largura inteira", () => {
    montar(false);
    const botao = screen.getByTestId("numeros-carregar-mais");
    expect(botao.className).toContain("w-full");
    expect(botao.className).toContain("border-border");
  });

  it("clicar em Carregar mais pede a próxima página", () => {
    carregarMais.mockClear();
    montar(false);
    fireEvent.click(screen.getByTestId("numeros-carregar-mais"));
    expect(carregarMais).toHaveBeenCalledTimes(1);
  });

  it("desligado: a marcação antiga (sem data-rd-voz, ligação numa linha só)", () => {
    const { container } = montar(false);
    expect(container.querySelector("[data-rd-voz]")).toBeNull();
    expect(container.querySelector("[data-ligacao]")?.className).toContain("bg-muted/30");
  });

  it("ligado: linhas em cartão e 'Não atendida' em destaque", () => {
    const { container } = montar(true);
    expect(container.querySelectorAll('[data-rd-voz="linha"]')).toHaveLength(2);
    expect(screen.getByText("Não atendida").className).toContain("text-destructive");
  });
});
