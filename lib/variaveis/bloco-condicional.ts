/**
 * O BLOCO CONDICIONAL `{{#campo}}...{{/campo}}` — a linha que só existe quando
 * o campo existe.
 *
 * Sem isto, quem escreve a mensagem tem duas saídas ruins: omitir o dado (e o
 * cliente recebe "Apólice:" sem nada) ou criar uma regra por combinação de
 * campos preenchidos. O bloco resolve os dois: o que está entre `{{#campo}}` e
 * `{{/campo}}` sai quando o campo TEM valor e sai VAZIO quando não tem.
 *
 * ─── A LINHA INTEIRA SOME ──────────────────────────────────────────────────
 *
 * Bloco que resolve vazio e é o conteúdo da linha leva a linha junto (e o `\n`
 * dela), então o cliente não recebe linha em branco nem rótulo órfão:
 *
 *   `{{#seguro_apolice}}🔢 Apólice: {{seguro_apolice}}{{/seguro_apolice}}`
 *
 * Bloco no meio de uma linha com texto em volta só perde o miolo — a linha
 * fica, e isso é declarado, não acidente.
 *
 * ─── Quem decide se o bloco fica é QUEM RENDERIZA ──────────────────────────
 *
 * Este módulo é puro e não lê variável nenhuma: recebe de cada renderizador a
 * pergunta "este bloco fica?" (`blocoFica`). Automação e follow-up respondem
 * "só se a variável produz texto" (apagam o bloco vazio); campanha responde
 * "sempre" (mantém a linha com a variável visível, e a pessoa sem o dado é
 * marcada como falta, como sempre foi).
 *
 * ─── Regras de sintaxe (iguais às do repositório oficial, #4339) ───────────
 *
 * - Não há aninhamento do mesmo nome: o fechamento é o primeiro `{{/nome}}` do
 *   MESMO nome; blocos de nomes diferentes dentro do miolo são resolvidos na
 *   volta seguinte.
 * - Bloco sem fechamento (ou fechado por outro nome) é texto solto — não se
 *   apaga conteúdo de quem errou a sintaxe.
 * - O miolo sai CRU daqui: quem resolve as marcações dele é a passada normal
 *   do renderizador, uma vez.
 * - Texto sem `{{#` sai byte a byte igual (nem a quebra de linha `\r\n` muda).
 *
 * Único desvio do oficial: o ponto do nome é escapado na regex do fechamento,
 * então `{{/lead.title}}` não casa com `{{/leadXtitle}}`.
 */

/** ABERTURA de bloco: `{{#campo}}`. Sem reserva nem modificador — o bloco só PERGUNTA. */
export const ABERTURA_DE_BLOCO = /\{\{#\s*([\w.]+)\s*\}\}/;

/**
 * O que fica no texto quando um bloco é apagado, até a passada das marcações
 * terminar — é preciso saber, DEPOIS dela, se a linha ficou só com o bloco.
 * Caractere NUL: não é digitável no editor de mensagem e não é `\s`.
 */
export const BLOCO_REMOVIDO = "\u0000";

/** Teto de voltas: um bloco por volta, e nenhum texto de mensagem tem 50. */
const VOLTAS_MAXIMAS = 50;

/** O texto usa a sintaxe de bloco? Quem não usa não passa por nada deste módulo. */
export function temBlocoCondicional(texto: string): boolean {
  return texto.includes("{{#");
}

function escaparRegex(texto: string): string {
  return texto.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Troca cada bloco `{{#campo}}...{{/campo}}` pelo MIOLO (o bloco fica) ou pela
 * marca `BLOCO_REMOVIDO` (o bloco sai). Rode ANTES da substituição das
 * variáveis e, depois dela, `semLinhasDeBlocoRemovido`.
 */
export function resolverBlocos(texto: string, blocoFica: (nome: string) => boolean): string {
  if (!temBlocoCondicional(texto)) return texto;
  let saida = texto;
  // O primeiro bloco que aparece é o mais externo; o miolo dele (que pode
  // trazer outros blocos) volta para a próxima volta.
  for (let voltas = 0; voltas < VOLTAS_MAXIMAS; voltas += 1) {
    const abre = ABERTURA_DE_BLOCO.exec(saida);
    if (!abre) return saida;
    const nome = abre[1] ?? "";
    if (nome === "") return saida;
    const depoisDaAbertura = abre.index + abre[0].length;
    const fecha = new RegExp(String.raw`\{\{\/\s*${escaparRegex(nome)}\s*\}\}`).exec(
      saida.slice(depoisDaAbertura),
    );
    // Sem fechamento, `{{#campo}}` é texto solto.
    if (!fecha) return saida;
    const miolo = saida.slice(depoisDaAbertura, depoisDaAbertura + fecha.index);
    const depoisDoFechamento = depoisDaAbertura + fecha.index + fecha[0].length;
    saida =
      saida.slice(0, abre.index) +
      (blocoFica(nome) ? miolo : BLOCO_REMOVIDO) +
      saida.slice(depoisDoFechamento);
  }
  return saida;
}

/**
 * Apaga as LINHAS que ficaram só com a marca de bloco removido — é isto que faz
 * a linha do rótulo sumir em vez de virar buraco na mensagem. Bloco no meio de
 * uma linha com texto em volta só perde a marca: a linha fica. Texto sem a
 * marca volta intacto.
 */
export function semLinhasDeBlocoRemovido(texto: string): string {
  if (!texto.includes(BLOCO_REMOVIDO)) return texto;
  const mantidas: string[] = [];
  for (const linha of texto.split(/\r?\n/)) {
    if (linha.includes(BLOCO_REMOVIDO) && linha.replaceAll(BLOCO_REMOVIDO, "").trim() === "") {
      continue;
    }
    mantidas.push(linha.replaceAll(BLOCO_REMOVIDO, ""));
  }
  return mantidas.join("\n");
}
