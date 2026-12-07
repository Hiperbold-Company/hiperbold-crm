/**
 * Prévia da mensagem da campanha no v2: o que veio das variáveis em pedaços
 * (sublinhado) e a hora no balão. Com a chave desligada, o DOM é o de antes.
 */
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import {
  PreviaDaMensagemDaCampanha,
  pedacosDoExemplo,
  textoDeExemplo,
} from "@/app/app/campaigns/_components/PreviaDaMensagemDaCampanha";
import { ProvedorDoRedesign } from "@/lib/redesign/contexto";

const AGORA = new Date("2026-12-07T13:00:00Z");
const FUSO = "America/Sao_Paulo";

afterEach(cleanup);

describe("pedacosDoExemplo", () => {
  const casos = [
    "Oi {{nome}}, tudo bem?",
    "{{saudacao}}, {{primeiro_nome}}! Novidade da semana.",
    'Olá {{primeiro_nome|"aluno"}}.',
    "Sem variável nenhuma.",
    "Token desconhecido {{lead.gancho}} fica literal.",
    "{{#nome}}Linha condicional de {{nome}}{{/nome}} fim",
  ];
  it.each(casos)("a junção dos pedaços é o mesmo texto do exemplo: %s", (texto) => {
    const p = pedacosDoExemplo(texto, "Maria Silva", AGORA, FUSO);
    expect(p).not.toBeNull();
    expect(p!.map((x) => x.texto).join("")).toBe(textoDeExemplo(texto, "Maria Silva", AGORA, FUSO));
  });

  it("marca como variável só o que saiu da troca", () => {
    const p = pedacosDoExemplo("Oi {{nome}}, tudo bem?", "Maria Silva", AGORA, FUSO)!;
    expect(p).toEqual([
      { texto: "Oi ", variavel: false },
      { texto: "Maria Silva", variavel: true },
      { texto: ", tudo bem?", variavel: false },
    ]);
  });
});

describe("PreviaDaMensagemDaCampanha", () => {
  const texto = "Oi {{nome}}, tudo bem?";

  it("com a chave desligada: texto inteiro, sem pedaços, sem hora, sem marcas", () => {
    const { container } = render(<PreviaDaMensagemDaCampanha texto={texto} />);
    const p = screen.getByTestId("previa-texto");
    expect(p.children).toHaveLength(0);
    expect(p.textContent).toBe("Oi Maria Silva, tudo bem?");
    expect(container.querySelectorAll("[data-rd-campanha]")).toHaveLength(0);
  });

  it("com a chave ligada: o nome sublinhável e a hora no balão", () => {
    const { container } = render(
      <ProvedorDoRedesign ligado>
        <PreviaDaMensagemDaCampanha texto={texto} />
      </ProvedorDoRedesign>,
    );
    const vars = container.querySelectorAll('[data-rd-campanha="previa-variavel"]');
    expect([...vars].map((v) => v.textContent)).toEqual(["Maria Silva"]);
    expect(screen.getByTestId("previa-texto").textContent).toBe("Oi Maria Silva, tudo bem?");
    const hora = container.querySelector('[data-rd-campanha="previa-balao"] [data-rd-campanha="previa-hora"]');
    expect(hora?.textContent).toMatch(/\d{1,2}:\d{2}/);
  });

  it("com conteúdo pronto (modelo aprovado), o v2 não acrescenta hora", () => {
    const { container } = render(
      <ProvedorDoRedesign ligado>
        <PreviaDaMensagemDaCampanha>
          <span>modelo</span>
        </PreviaDaMensagemDaCampanha>
      </ProvedorDoRedesign>,
    );
    expect(container.querySelector('[data-rd-campanha="previa-hora"]')).toBeNull();
  });
});
