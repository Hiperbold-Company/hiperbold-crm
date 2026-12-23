/**
 * O texto que chega a `t()` por variável ou propriedade e a varredura de chave não resolve
 * (`t(erro)`, `t(estado.rotulo)`, `t(MAPA[x] ?? y)`): todo literal atribuído, no MESMO
 * arquivo, a um nome que alguma chamada `t()`/`traduzir()` do arquivo lê. Concatenação de literais
 * (`"a " + "b"`) conta como a frase inteira, que é a chave em execução.
 */
import { readFileSync } from "node:fs";

import ts from "typescript";

import { arquivosDeCodigo, caminhoRelativo } from "./varrer-codigo";

/**
 * O que NÃO é texto de tela e por isso não é cobrado: valor de enum ou identificador de uma palavra
 * minúscula (`open`, `assign_owner`), sigla (`WAHA`) e classe CSS (`sm:w-56`, `bg-x/60`).
 * LIMITE: um rótulo de uma palavra só, todo minúsculo (`"ativo"`) ou todo maiúsculo, passa sem
 * inglês. Cobrar isso também traria só ruído de enum e classe.
 */
const NAO_E_TEXTO = /^([a-z0-9_]*|[A-Z0-9_]+|(?=[^ ]*[-:[/])[a-z0-9_:\-/[\]]+)$/;

function literal(no: ts.Expression): string | null {
  if (ts.isStringLiteralLike(no)) return no.text;
  if (ts.isParenthesizedExpression(no)) return literal(no.expression);
  if (ts.isBinaryExpression(no) && no.operatorToken.kind === ts.SyntaxKind.PlusToken) {
    const a = literal(no.left);
    const b = literal(no.right);
    return a === null || b === null ? null : a + b;
  }
  return null;
}

function folhas(no: ts.Expression, achou: (texto: string, no: ts.Node) => void): void {
  const texto = literal(no);
  if (texto !== null) return achou(texto, no);
  if (ts.isConditionalExpression(no)) {
    folhas(no.whenTrue, achou);
    folhas(no.whenFalse, achou);
  } else if (ts.isBinaryExpression(no)) {
    folhas(no.left, achou);
    folhas(no.right, achou);
  } else if (ts.isObjectLiteralExpression(no)) {
    for (const p of no.properties) if (ts.isPropertyAssignment(p)) folhas(p.initializer, achou);
  } else if (ts.isArrayLiteralExpression(no)) {
    for (const e of no.elements) folhas(e, achou);
  } else if (
    ts.isAsExpression(no) ||
    ts.isSatisfiesExpression(no) ||
    ts.isParenthesizedExpression(no)
  ) {
    folhas(no.expression, achou);
  }
}

function nomesLidos(no: ts.Expression, nomes: Set<string>): void {
  if (ts.isIdentifier(no)) nomes.add(no.text);
  else if (ts.isPropertyAccessExpression(no)) nomes.add(no.name.text);
  else if (ts.isElementAccessExpression(no)) nomesLidos(no.expression, nomes);
  else if (ts.isBinaryExpression(no)) {
    nomesLidos(no.left, nomes);
    nomesLidos(no.right, nomes);
  } else if (ts.isConditionalExpression(no)) {
    nomesLidos(no.whenTrue, nomes);
    nomesLidos(no.whenFalse, nomes);
  } else if (ts.isNonNullExpression(no) || ts.isParenthesizedExpression(no)) {
    nomesLidos(no.expression, nomes);
  }
}

/** Frase → primeiro `arquivo:linha` onde ela é escrita. */
export function frasesPorVariavel(raizes: readonly string[]): Map<string, string> {
  const achadas = new Map<string, string>();
  for (const arquivo of arquivosDeCodigo(raizes)) {
    const rel = caminhoRelativo(arquivo);
    if (rel.startsWith("lib/i18n/")) continue;
    const src = readFileSync(arquivo, "utf8");
    if (!/\bt\(|\btraduzir\(/.test(src)) continue;
    const fonte = ts.createSourceFile(arquivo, src, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
    const nomes = new Set<string>();
    const colher = (no: ts.Node): void => {
      if (ts.isCallExpression(no) && no.arguments[0]) {
        const chamada = no.expression.getText(fonte).split(".").pop();
        if (chamada === "t" || chamada === "traduzir") nomesLidos(no.arguments[0], nomes);
      }
      ts.forEachChild(no, colher);
    };
    colher(fonte);
    const registra = (texto: string, no: ts.Node) => {
      if (NAO_E_TEXTO.test(texto) || achadas.has(texto)) return;
      achadas.set(texto, `${rel}:${fonte.getLineAndCharacterOfPosition(no.getStart()).line + 1}`);
    };
    const visita = (no: ts.Node): void => {
      if (ts.isPropertyAssignment(no) && nomes.has(no.name.getText(fonte))) {
        folhas(no.initializer, registra);
      } else if (ts.isVariableDeclaration(no) && no.initializer && nomes.has(no.name.getText(fonte))) {
        folhas(no.initializer, registra);
      } else if (
        ts.isBinaryExpression(no) &&
        no.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
        ts.isIdentifier(no.left) &&
        nomes.has(no.left.text)
      ) {
        folhas(no.right, registra);
      }
      ts.forEachChild(no, visita);
    };
    visita(fonte);
  }
  return achadas;
}
