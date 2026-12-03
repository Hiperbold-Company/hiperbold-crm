/**
 * CAMPANHA COM IMAGEM NO V2: os cartões de "Por onde enviar", a caixa da imagem nos
 * quatro estados, o intervalo em minutos e o diálogo da troca de tipo ganham as marcas
 * `data-rd-campanha` / `data-rd-dialogos` com a chave ligada, e nenhuma desligada.
 * O bloco CSS "redesign: campanha com imagem" fica depois do "d172 coexistência" e antes
 * da onda 5. NÃO prova a aparência: jsdom não pinta.
 */
import fs from "node:fs";
import path from "node:path";

import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@/hooks/i18n/useT", () => ({ useT: () => (s: string) => s }));

import { ImagemDaCampanha } from "@/app/app/campaigns/_components/ImagemDaCampanha";
import { IntervaloDaCampanha } from "@/app/app/campaigns/_components/IntervaloDaCampanha";
import { TipoDaCampanha } from "@/app/app/campaigns/_components/TipoDaCampanha";
import { TrocaDeTipoDaCampanha } from "@/app/app/campaigns/_components/TrocaDeTipoDaCampanha";
import { ProvedorDoRedesign } from "@/lib/redesign/contexto";

const IMAGEM = { storage_path: "org/c/x.png", mime: "image/png", filename: "x.png", size_bytes: 2048 };

function comChave(ligado: boolean, ui: React.ReactNode) {
  return render(<ProvedorDoRedesign ligado={ligado}>{ui}</ProvedorDoRedesign>);
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("Por onde enviar — cartões", () => {
  it("ligado: radiogroup marcado, cada cartão com ícone, título, texto e rodapé", () => {
    comChave(
      true,
      <TipoDaCampanha valor="oficial" contagem={{ oficial: 2, naoOficial: 0 }} travado onChange={() => {}} />,
    );
    const grupo = screen.getByRole("radiogroup");
    expect(grupo.getAttribute("data-rd-campanha")).toBe("tipo");
    const cartoes = screen.getAllByRole("radio");
    expect(cartoes).toHaveLength(2);
    for (const c of cartoes) {
      expect(c.getAttribute("data-rd-campanha")).toBe("tipo-cartao");
      for (const peca of ["tipo-icone", "tipo-titulo", "tipo-texto", "tipo-rodape"]) {
        expect(c.querySelector(`[data-rd-campanha="${peca}"]`)).not.toBeNull();
      }
    }
    expect(cartoes[0]).toHaveAttribute("aria-checked", "true");
    expect(cartoes[1]).toHaveAttribute("aria-disabled", "true");
    expect(screen.getByText("O tipo não muda depois que a campanha sai do rascunho.").getAttribute("data-rd-campanha")).toBe(
      "tipo-travado",
    );
  });

  it("desligado: nenhuma marca", () => {
    const { container } = comChave(
      false,
      <TipoDaCampanha valor="oficial" contagem={{ oficial: 2, naoOficial: 1 }} travado onChange={() => {}} />,
    );
    expect(container.querySelector("[data-rd-campanha]")).toBeNull();
  });
});

describe("Imagem — os quatro estados", () => {
  it("vazio: a caixa tracejada é `imagem-vazia` dentro de `imagem`", () => {
    const { container } = comChave(true, <ImagemDaCampanha campanhaId="c" valor={null} editavel onChange={() => {}} />);
    expect(container.querySelector('[data-rd-campanha="imagem"]')).toHaveAttribute("data-estado", "vazio");
    expect(container.querySelector('[data-rd-campanha="imagem-vazia"]')).not.toBeNull();
  });

  it("erro: arquivo de tipo errado troca a peça para `imagem-erro`", async () => {
    const user = userEvent.setup({ applyAccept: false });
    const { container } = comChave(true, <ImagemDaCampanha campanhaId="c" valor={null} editavel onChange={() => {}} />);
    await user.upload(screen.getByLabelText("Escolher imagem"), new File(["x"], "a.gif", { type: "image/gif" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Use JPG ou PNG.");
    expect(container.querySelector('[data-rd-campanha="imagem-erro"]')).not.toBeNull();
    expect(container.querySelector('[data-rd-campanha="imagem-vazia"]')).toBeNull();
  });

  it("carregando: a caixa do envio é `imagem-carregando`", async () => {
    vi.stubGlobal("fetch", vi.fn(() => new Promise(() => {})));
    const user = userEvent.setup();
    const { container } = comChave(true, <ImagemDaCampanha campanhaId="c" valor={null} editavel onChange={() => {}} />);
    await user.upload(screen.getByLabelText("Escolher imagem"), new File(["x"], "a.png", { type: "image/png" }));
    expect(await screen.findByText("Enviando imagem…")).toBeInTheDocument();
    expect(container.querySelector('[data-rd-campanha="imagem-carregando"]')).not.toBeNull();
  });

  it("prévia: miniatura e ações marcadas; sem edição, sem ações", () => {
    vi.stubGlobal("fetch", vi.fn(() => new Promise(() => {})));
    const { container, rerender } = comChave(
      true,
      <ImagemDaCampanha campanhaId="c" valor={IMAGEM} editavel onChange={() => {}} />,
    );
    expect(container.querySelector('[data-rd-campanha="imagem-previa"]')).not.toBeNull();
    expect(container.querySelector('[data-rd-campanha="imagem-miniatura"]')).not.toBeNull();
    expect(container.querySelector('[data-rd-campanha="imagem-acoes"]')).not.toBeNull();
    rerender(
      <ProvedorDoRedesign ligado>
        <ImagemDaCampanha campanhaId="c" valor={IMAGEM} editavel={false} onChange={() => {}} />
      </ProvedorDoRedesign>,
    );
    expect(container.querySelector('[data-rd-campanha="imagem-acoes"]')).toBeNull();
  });

  it("desligado: nenhuma marca", () => {
    vi.stubGlobal("fetch", vi.fn(() => new Promise(() => {})));
    const { container } = comChave(false, <ImagemDaCampanha campanhaId="c" valor={IMAGEM} editavel onChange={() => {}} />);
    expect(container.querySelector("[data-rd-campanha]")).toBeNull();
  });
});

describe("Intervalo em minutos", () => {
  it("ligado: linha, dois campos e ajuda marcados; erro deixa o campo inválido", async () => {
    const user = userEvent.setup();
    const { container } = comChave(true, <IntervaloDaCampanha intervaloSegundos={null} variacaoSegundos={0} onChange={() => {}} />);
    expect(container.querySelector('[data-rd-campanha="intervalo"]')).not.toBeNull();
    expect(container.querySelectorAll('[data-rd-campanha="intervalo-campo"]')).toHaveLength(2);
    expect(container.querySelector('[data-rd-campanha="intervalo-ajuda"]')).not.toBeNull();
    await user.type(screen.getByLabelText("Intervalo mínimo, em minutos"), "0");
    expect(screen.getByRole("alert")).toHaveTextContent("O mínimo é 1 minuto.");
    expect(screen.getByLabelText("Intervalo mínimo, em minutos")).toHaveAttribute("aria-invalid", "true");
  });

  it("desligado: nenhuma marca", () => {
    const { container } = comChave(false, <IntervaloDaCampanha intervaloSegundos={120} variacaoSegundos={60} onChange={() => {}} />);
    expect(container.querySelector("[data-rd-campanha]")).toBeNull();
  });
});

describe("Diálogo da troca de tipo", () => {
  const perdas = { imagem: true, intervalo: { de: "2", ate: "5" } };

  it("ligado: título, descrição, lista de avisos e ações com as peças dos diálogos", () => {
    comChave(true, <TrocaDeTipoDaCampanha para="oficial" perdas={perdas} onCancelar={() => {}} onConfirmar={() => {}} />);
    expect(screen.getByText("Trocar para API Oficial?").getAttribute("data-rd-dialogos")).toBe("titulo");
    const lista = screen.getByRole("list");
    expect(lista.getAttribute("data-rd-dialogos")).toBe("lista");
    expect(lista.querySelectorAll(':scope > [data-rd-dialogos="aviso"]')).toHaveLength(2);
    expect(screen.getByRole("button", { name: "Trocar e limpar" }).closest('[data-rd-dialogos="acoes"]')).not.toBeNull();
  });

  it("desligado: nenhuma marca", () => {
    comChave(false, <TrocaDeTipoDaCampanha para="oficial" perdas={perdas} onCancelar={() => {}} onConfirmar={() => {}} />);
    expect(document.body.querySelector("[data-rd-dialogos]")).toBeNull();
  });
});

describe("globals.css", () => {
  it("o bloco da campanha fica depois do d172 e antes da onda 5", () => {
    const css = fs.readFileSync(path.join(process.cwd(), "app/globals.css"), "utf8");
    const d172 = css.indexOf("/* redesign: d172 coexistência — fim");
    const ini = css.indexOf("/* redesign: campanha com imagem ─");
    const fim = css.indexOf("/* redesign: campanha com imagem — fim");
    const onda5 = css.indexOf("/* redesign: onda5 plataforma ─");
    expect(d172).toBeGreaterThan(-1);
    expect(ini).toBeGreaterThan(d172);
    expect(fim).toBeGreaterThan(ini);
    expect(onda5).toBeGreaterThan(fim);
    const bloco = css.slice(ini, fim);
    for (const linha of bloco.split("\n").filter((l) => l.includes("{") && !l.trim().startsWith("@media"))) {
      expect(linha).toContain('[data-redesign="ligado"]');
    }
  });
});
