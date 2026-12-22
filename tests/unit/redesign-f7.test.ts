/**
 * Visual v2 das peças novas da fase 7 (bloco `/* redesign: f7 *\/` de
 * app/globals.css). Duas garantias: com a chave desligada nenhuma regra casa
 * (todo seletor começa por `[data-redesign="ligado"]`), e nenhuma peça nova
 * ficou sem desenho.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

const css = readFileSync(join(process.cwd(), "app/globals.css"), "utf8");
const inicio = css.indexOf("/* redesign: f7 ───");
const fim = css.indexOf("/* redesign: f7 — fim");
const bloco = css.slice(inicio, fim).replace(/\/\*[\s\S]*?\*\//g, "");

/** Seletores de cada regra do bloco, entrando nos @media. */
function seletores(texto: string): string[] {
  const saida: string[] = [];
  const re = /([^{}]+)\{/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(texto))) {
    const cab = m[1]!.trim();
    if (cab.startsWith("@")) continue;
    saida.push(...cab.split(",").map((s) => s.trim()).filter(Boolean));
  }
  return saida;
}

const PECAS: Array<[familia: string, peca: string]> = [
  ["chat", "lote"],
  ["chat", "lote-acao"],
  ["chat", "etiqueta"],
  ["chat", "busca-bloco"],
  ["chat", "busca-destaque"],
  ["chat", "busca-mais"],
  ["chat", "enviar-grupo"],
  ["chat", "enviar-opcoes"],
  ["chat", "aviso-ritmo"],
  ["chat", "aviso-ritmo-barra"],
  ["chat", "agendada-anexo"],
  ["pipeline", "chat-janela"],
  ["pipeline", "chat-cabecalho"],
  ["pipeline", "chat-pilula"],
  ["agenda", "servico-profissionais"],
  ["agenda", "servico-profissional"],
  ["agenda", "servico-ordem"],
  ["configuracoes", "foto"],
  ["configuracoes", "foto-avatar"],
  ["configuracoes", "foto-acoes"],
  ["dialogos", "aceite"],
  ["entrar", "final-convite"],
  ["entrar", "respostas-lista"],
  ["entrar", "respostas-cartao"],
  ["entrar", "respostas-rodape"],
  ["metricas", "previsao"],
  ["metricas", "previsao-aviso"],
  ["metricas", "previsao-linha"],
  ["metricas", "tabela"],
  ["metricas", "tabela-sub"],
  ["metricas", "vazio"],
];

describe("redesign: f7", () => {
  it("o bloco existe e vem antes do 'onda5 celular', que fecha o arquivo", () => {
    expect(inicio).toBeGreaterThan(0);
    expect(fim).toBeGreaterThan(inicio);
    expect(css.indexOf("/* redesign: onda5 celular ───")).toBeGreaterThan(fim);
  });

  it("toda regra é escopada pela chave", () => {
    const lista = seletores(bloco);
    expect(lista.length).toBeGreaterThan(30);
    expect(lista.filter((s) => !s.startsWith('[data-redesign="ligado"]'))).toEqual([]);
  });

  it.each(PECAS)("a peça %s/%s tem desenho", (familia, peca) => {
    expect(bloco).toContain(`[data-rd-${familia}="${peca}"]`);
  });

  it("só usa cores de variável, nunca hex solto", () => {
    expect(bloco.match(/#[0-9a-fA-F]{3,8}\b/g) ?? []).toEqual([]);
  });
});
