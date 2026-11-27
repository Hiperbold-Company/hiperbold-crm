/**
 * ONDA 7 — IA e Automações: cabeçalho de ponta a ponta, lupa na busca e ações
 * do cartão em texto.
 *
 * (a) As peças novas são atributos `data-rd-faixa` / `data-rd-lupa`, e a regra
 *     que usa cada um existe no CSS sob `[data-redesign="ligado"]`.
 * (b) `ListaPadrao` só marca a raiz quando a tela pede (`pontaAPonta`).
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import { ListaPadrao } from "@/components/redesign/ListaPadrao";

const css = readFileSync(join(process.cwd(), "app/globals.css"), "utf8");
const bloco = css.slice(css.indexOf("/* redesign: onda7 casco ──"), css.indexOf("/* redesign: onda7 casco — fim"));

function montar(extra: { pontaAPonta?: boolean; resumoNoCabecalho?: boolean } = {}) {
  return render(
    <ListaPadrao<{ id: string }>
      rotulo="Execuções"
      resumo={[{ rotulo: "Execuções", valor: "3" }]}
      busca={{ placeholder: "Buscar" }}
      pilulas={[{ id: "todos", rotulo: "Todos", contagem: 1 }]}
      colunas={[{ id: "id", titulo: "Id", celula: (l) => l.id }]}
      linhas={[{ id: "a" }]}
      chave={(l) => l.id}
      filtrar={() => true}
      vazio="Nada"
      {...extra}
    />,
  );
}

afterEach(cleanup);

describe("ListaPadrao — marca da faixa e lupa", () => {
  it("sem pontaAPonta a raiz não leva a marca", () => {
    const { container } = montar();
    expect(container.querySelector("[data-rd-faixa]")).toBeNull();
  });

  it("com pontaAPonta a raiz leva data-rd-faixa=lista", () => {
    const { container } = montar({ pontaAPonta: true });
    expect(container.firstElementChild?.getAttribute("data-rd-faixa")).toBe("lista");
  });

  it("a busca tem a lupa dentro do campo marcado, com o recuo à esquerda", () => {
    const { container } = montar();
    const campo = container.querySelector('[data-rd-lupa="campo"]')!;
    expect(campo.querySelector("svg")).not.toBeNull();
    expect(campo.querySelector('input[type="search"]')!.className).toContain("pl-9");
  });

  it("resumoNoCabecalho põe os números à direita do título", () => {
    const { container } = montar({ resumoNoCabecalho: true });
    expect(container.querySelector('[data-rd-lista="resumo-compacto"]')).not.toBeNull();
  });
});

describe("CSS do casco — telas de IA e Automações", () => {
  it("o <main> perde o respiro nas telas marcadas, só no computador", () => {
    expect(bloco).toMatch(/@media \(min-width: 768px\)[\s\S]*main\[data-rd-casco="principal"\]:has\(\[data-rd-faixa\]\)\s*\{\s*padding: 0;/);
  });

  it("o cabeçalho vira faixa de ponta a ponta com borda inferior", () => {
    expect(bloco).toMatch(/\[data-rd-faixa="tela"\] > \[data-rd-faixa="cabecalho"\] \{[^}]*margin: 0 -24px;[^}]*border-bottom: 1px solid var\(--color-border\)/);
    expect(bloco).toMatch(/\[data-rd-faixa="tela"\] \{\s*padding: 0 24px 24px;/);
  });

  it("a lupa tem recuo próprio, e chips e ações do cartão perdem a borda", () => {
    expect(bloco).toMatch(/\[data-rd-lupa="campo"\] input\[data-slot="input"\] \{\s*padding-left: 36px !important;/);
    expect(bloco).toMatch(/\[data-rd-automacoes="filtros"\] > \[data-slot="button"\]\[data-variant\] \{\s*border-color: transparent;/);
    expect(bloco).toMatch(/\[data-rd-automacoes="cartao-rodape"\] \[data-slot="button"\]\[data-variant\] \{\s*border-color: transparent;/);
    expect(bloco).toMatch(/\.text-destructive \{\s*margin-left: auto;/);
  });

  it("toda regra nova começa por [data-redesign=\"ligado\"] (desligada nada casa)", () => {
    const novas = bloco.slice(bloco.indexOf("Telas de IA e Automações"));
    const seletores = novas.match(/^[ \t]*\[[^{]*\{/gm) ?? [];
    expect(seletores.length).toBeGreaterThan(5);
    for (const sel of seletores) expect(sel.trimStart().startsWith('[data-redesign="ligado"]')).toBe(true);
  });
});
