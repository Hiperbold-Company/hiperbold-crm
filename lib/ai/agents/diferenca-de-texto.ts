/**
 * A diferença entre dois textos, linha a linha, pronta para ler: o que não mudou
 * encolhe para duas linhas de contexto, e a linha trocada marca o trecho exato.
 *
 * Um prompt tem até 20.000 caracteres e costuma mudar numa frase: o texto
 * inteiro na tela esconde a mudança, e um parágrafo de 3.000 caracteres mostrado
 * duas vezes também.
 */
export type LinhaDaDiferenca =
  | { tipo: "igual"; texto: string }
  /** `trecho`: a parte trocada da linha, quando há uma linha par do outro lado. */
  | { tipo: "saiu" | "entrou"; texto: string; trecho?: { antes: string; meio: string; depois: string } }
  | { tipo: "omitidas"; quantas: number };

type Bruta = { tipo: "igual" | "saiu" | "entrou"; texto: string };

const CONTEXTO = 2;
/** Teto da tabela de comparação; acima dele, tudo que mudou aparece como trocado. */
const TETO_DE_CELULAS = 4_000_000;

function comparar(a: string[], b: string[]): Bruta[] {
  let ini = 0;
  while (ini < a.length && ini < b.length && a[ini] === b[ini]) ini++;
  let fim = 0;
  while (fim < a.length - ini && fim < b.length - ini && a[a.length - 1 - fim] === b[b.length - 1 - fim]) fim++;

  const A = a.slice(ini, a.length - fim);
  const B = b.slice(ini, b.length - fim);
  const igual = (texto: string): Bruta => ({ tipo: "igual", texto });
  const saida: Bruta[] = a.slice(0, ini).map(igual);

  let i = 0;
  let j = 0;
  if (A.length * B.length <= TETO_DE_CELULAS) {
    // Maior subsequência comum: `t[i][j]` = quantas linhas iguais restam a partir dali.
    const t = Array.from({ length: A.length + 1 }, () => new Uint16Array(B.length + 1));
    for (let x = A.length - 1; x >= 0; x--)
      for (let y = B.length - 1; y >= 0; y--)
        t[x]![y] = A[x] === B[y] ? t[x + 1]![y + 1]! + 1 : Math.max(t[x + 1]![y]!, t[x]![y + 1]!);
    while (i < A.length && j < B.length) {
      if (A[i] === B[j]) {
        saida.push(igual(A[i]!));
        i++;
        j++;
      } else if (t[i + 1]![j]! >= t[i]![j + 1]!) saida.push({ tipo: "saiu", texto: A[i++]! });
      else saida.push({ tipo: "entrou", texto: B[j++]! });
    }
  }
  while (i < A.length) saida.push({ tipo: "saiu", texto: A[i++]! });
  while (j < B.length) saida.push({ tipo: "entrou", texto: B[j++]! });
  return [...saida, ...a.slice(a.length - fim).map(igual)];
}

/** O miolo que difere entre duas linhas, ou `null` quando elas não têm nada em comum nas pontas. */
function trechos(saiu: string, entrou: string) {
  // Por caractere inteiro (e não por unidade UTF-16): não parte um emoji ao meio.
  const s = Array.from(saiu);
  const e = Array.from(entrou);
  let ini = 0;
  while (ini < s.length && ini < e.length && s[ini] === e[ini]) ini++;
  let fim = 0;
  while (fim < s.length - ini && fim < e.length - ini && s[s.length - 1 - fim] === e[e.length - 1 - fim]) fim++;
  if (ini + fim === 0) return null;
  const partir = (c: string[]) => ({
    antes: c.slice(0, ini).join(""),
    meio: c.slice(ini, c.length - fim).join(""),
    depois: c.slice(c.length - fim).join(""),
  });
  return { saiu: partir(s), entrou: partir(e) };
}

export function diferencaDeTexto(antes: string, depois: string): LinhaDaDiferenca[] {
  // Texto vazio não tem linha nenhuma.
  const linhas = (texto: string) => (texto === "" ? [] : texto.split("\n"));
  const brutas = comparar(linhas(antes), linhas(depois));
  const saida: LinhaDaDiferenca[] = [];

  let i = 0;
  while (i < brutas.length) {
    const inicio = i;
    if (brutas[i]!.tipo === "igual") {
      while (i < brutas.length && brutas[i]!.tipo === "igual") i++;
      const bloco = brutas.slice(inicio, i);
      const doInicio = inicio === 0 ? 0 : CONTEXTO;
      const doFim = i === brutas.length ? 0 : CONTEXTO;
      const quantas = bloco.length - doInicio - doFim;
      // Trocar uma linha por "1 linha sem mudança" não encolhe nada.
      if (quantas <= 1) saida.push(...(bloco as LinhaDaDiferenca[]));
      else {
        saida.push(...(bloco.slice(0, doInicio) as LinhaDaDiferenca[]));
        saida.push({ tipo: "omitidas", quantas });
        saida.push(...(bloco.slice(bloco.length - doFim, bloco.length) as LinhaDaDiferenca[]));
      }
      continue;
    }
    while (i < brutas.length && brutas[i]!.tipo !== "igual") i++;
    const bloco = brutas.slice(inicio, i);
    const sairam = bloco.filter((l) => l.tipo === "saiu");
    const entraram = bloco.filter((l) => l.tipo === "entrou");
    const pares =
      sairam.length === entraram.length ? sairam.map((l, k) => trechos(l.texto, entraram[k]!.texto)) : [];
    sairam.forEach((l, k) =>
      saida.push({ tipo: "saiu", texto: l.texto, ...(pares[k] ? { trecho: pares[k]!.saiu } : {}) }),
    );
    entraram.forEach((l, k) =>
      saida.push({ tipo: "entrou", texto: l.texto, ...(pares[k] ? { trecho: pares[k]!.entrou } : {}) }),
    );
  }
  return saida;
}
