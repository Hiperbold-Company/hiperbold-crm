import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { ProvedorDoRedesign } from "@/lib/redesign/contexto";

vi.mock("@/hooks/i18n/useT", () => ({ useT: () => (chave: string) => chave }));

import { AgendaNaLigacao } from "./AgendaNaLigacao";

const FRASE_ANTIGA =
  "Ligado, o agente consulta a agenda e marca ou remarca horários enquanto fala com o cliente. Antes de gravar, ele lê o dia e a hora e só marca depois que a pessoa disser sim. Vale só para quem já estava no cadastro antes de ligar (contato criado por uma ligação não conta), e em cada ligação ele marca ou remarca no máximo 2 vezes. Desligado, o agente não mexe na agenda.";
const METADE_LIGADO =
  "Ligado, o agente consulta a agenda e marca ou remarca horários enquanto fala com o cliente. Antes de gravar, ele lê o dia e a hora e só marca depois que a pessoa disser sim.";
const METADE_LIMITES =
  "Vale só para quem já estava no cadastro antes de ligar (contato criado por uma ligação não conta), e em cada ligação ele marca ou remarca no máximo 2 vezes. Desligado, o agente não mexe na agenda.";

function montar(redesign: boolean, onCheckedChange = vi.fn()) {
  render(
    <ProvedorDoRedesign ligado={redesign}>
      <AgendaNaLigacao checked={false} onCheckedChange={onCheckedChange} />
    </ProvedorDoRedesign>,
  );
  return onCheckedChange;
}

afterEach(cleanup);

describe("Agenda na ligação — texto da chave", () => {
  it("desligado: a frase inteira antiga num único parágrafo, sem 'Limites:'", () => {
    montar(false);
    expect(screen.getByText(FRASE_ANTIGA).tagName).toBe("P");
    expect(screen.queryByText("Limites:")).toBeNull();
  });

  it("ligado: 'Limites:' e as duas metades, cada uma no seu lugar", () => {
    montar(true);
    const limites = screen.getByText("Limites:");
    expect(limites.parentElement?.textContent).toContain(METADE_LIMITES);
    expect(screen.getByText(METADE_LIGADO)).toBeTruthy();
    expect(screen.queryByText(FRASE_ANTIGA)).toBeNull();
  });

  it("nos dois visuais a chave dispara onCheckedChange", () => {
    for (const rd of [false, true]) {
      const fn = montar(rd);
      fireEvent.click(screen.getByRole("switch", { name: "Marcar e remarcar horários na ligação" }));
      expect(fn).toHaveBeenCalledWith(true);
      cleanup();
    }
  });
});
