/**
 * O AVISO ANTES DE "INICIAR ENVIO" — a ponta da tela.
 *
 * A conta é provada em `lib/campanhas/modo-de-teste-do-canal.test.ts`; aqui se
 * prova que a tela MOSTRA a contagem certa, com o caminho para liberar, que com
 * rodízio ela diz que a conta é do número principal, e que sem contagem não
 * aparece nada.
 */
import { render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";

import { AvisoDeModoDeTeste } from "./AvisoDeModoDeTeste";

vi.mock("next/link", () => ({
  default: ({ href, children }: { href: string; children: ReactNode }) => <a href={href}>{children}</a>,
}));
vi.mock("@/hooks/i18n/useT", () => ({ useT: () => (chave: string) => chave }));

describe("aviso do modo de teste na tela da campanha", () => {
  it("diz o número, a contagem que vai falhar e onde liberar", () => {
    render(<AvisoDeModoDeTeste numero="Vendas SP" vaoFalhar={37} />);

    const aviso = screen.getByTestId("aviso-modo-de-teste");
    expect(aviso).toHaveTextContent("O número Vendas SP está em modo de teste");
    expect(aviso).toHaveTextContent("37 destinatários desta campanha vão falhar");
    expect(aviso).toHaveTextContent("inclusive campanha");
    expect(aviso).toHaveTextContent("Configurar acesso da IA");
    expect(screen.getByRole("link", { name: "Abrir Conexões" })).toHaveAttribute("href", "/app/connections");
  });

  it("um só destinatário fala no singular", () => {
    render(<AvisoDeModoDeTeste numero="Vendas SP" vaoFalhar={1} />);
    const aviso = screen.getByTestId("aviso-modo-de-teste");
    expect(aviso).toHaveTextContent("1 destinatário desta campanha vai falhar");
    expect(aviso).not.toHaveTextContent("{n}");
  });

  it("com rodízio, a conta é dita do número principal", () => {
    render(<AvisoDeModoDeTeste numero="Vendas SP" vaoFalhar={5} comRodizio />);
    expect(screen.getByTestId("aviso-modo-de-teste")).toHaveTextContent(
      "O número principal Vendas SP está em modo de teste: 5 destinatários desta campanha vão falhar se saírem por ele.",
    );
  });

  it("acima do teto da contagem, a frase diz 'mais de N' (com e sem rodízio)", () => {
    const { unmount } = render(<AvisoDeModoDeTeste numero="Vendas SP" vaoFalhar={1000} maisDe />);
    expect(screen.getByTestId("aviso-modo-de-teste")).toHaveTextContent(
      "O número Vendas SP está em modo de teste: mais de 1000 destinatários desta campanha vão falhar.",
    );
    unmount();
    render(<AvisoDeModoDeTeste numero="Vendas SP" vaoFalhar={1000} maisDe comRodizio />);
    expect(screen.getByTestId("aviso-modo-de-teste")).toHaveTextContent(
      "O número principal Vendas SP está em modo de teste: mais de 1000 destinatários desta campanha vão falhar se saírem por ele.",
    );
  });

  it("sem conferir a fila inteira, o aviso aparece sem número (com e sem rodízio)", () => {
    const { unmount } = render(<AvisoDeModoDeTeste numero="Vendas SP" vaoFalhar={0} naoConferido />);
    const aviso = screen.getByTestId("aviso-modo-de-teste");
    expect(aviso).toHaveTextContent(
      "O número Vendas SP está em modo de teste: destinatários fora da lista de teste vão falhar.",
    );
    expect(aviso).toHaveTextContent("Configurar acesso da IA");
    expect(aviso).not.toHaveTextContent("{n}");
    unmount();
    render(<AvisoDeModoDeTeste numero="Vendas SP" vaoFalhar={0} naoConferido comRodizio />);
    expect(screen.getByTestId("aviso-modo-de-teste")).toHaveTextContent(
      "O número principal Vendas SP está em modo de teste: destinatários fora da lista de teste vão falhar se saírem por ele.",
    );
  });

  it("sem ninguém a perder, o aviso não existe", () => {
    render(<AvisoDeModoDeTeste numero="Vendas SP" vaoFalhar={0} />);
    expect(screen.queryByTestId("aviso-modo-de-teste")).toBeNull();
  });
});

describe("aviso do modo de teste — redesign (v76)", () => {
  it("com a chave ligada leva a marca do protótipo; desligada, nenhuma", async () => {
    const { ProvedorDoRedesign } = await import("@/lib/redesign/contexto");
    const { unmount } = render(
      <ProvedorDoRedesign ligado>
        <AvisoDeModoDeTeste numero="Vendas SP" vaoFalhar={3} />
      </ProvedorDoRedesign>,
    );
    expect(screen.getByTestId("aviso-modo-de-teste")).toHaveAttribute("data-rd-campanha", "aviso-teste");
    unmount();
    render(<AvisoDeModoDeTeste numero="Vendas SP" vaoFalhar={3} />);
    expect(screen.getByTestId("aviso-modo-de-teste")).not.toHaveAttribute("data-rd-campanha");
  });
});
