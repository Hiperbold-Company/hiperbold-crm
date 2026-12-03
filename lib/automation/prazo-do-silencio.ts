import {
  DIRECOES_COM_HORAS,
  GATILHO_SILENCIO,
  HORAS_MAX,
  HORAS_MIN,
  type DirecaoDoSilencio,
} from "@/lib/automation/gatilhos-de-tempo";

/**
 * O PRAZO DOS GATILHOS DE TEMPO COMO A TELA O DESENHA (fase 15, #5356 parte 2).
 *
 * O motor já aceita a janela em horas (12 a 72) quando quem está calado é o
 * cliente (`DIRECOES_COM_HORAS`); até aqui só a API a gravava, e as telas abriam
 * a regra em horas com o campo vazio. Estas regras puras são as MESMAS nos dois
 * editores (o de Regras e o desenho da automação), para que a mesma regra não
 * tenha duas leituras.
 */
export type UnidadeDoPrazo = "dias" | "horas";

/** Só o silêncio do cliente escolhe a unidade; nas outras direções e na etapa parada, dias. */
export function unidadeEscolhivel(evento: string, direcao: DirecaoDoSilencio): boolean {
  return evento === GATILHO_SILENCIO && (DIRECOES_COM_HORAS as readonly string[]).includes(direcao);
}

/** A unidade que vale de fato: horas só onde ela é escolhível. */
export function unidadeEfetiva(
  evento: string,
  direcao: DirecaoDoSilencio,
  unidade: UnidadeDoPrazo | undefined,
): UnidadeDoPrazo {
  return unidade === "horas" && unidadeEscolhivel(evento, direcao) ? "horas" : "dias";
}

/** Horas fora da régua (inteiro de 12 a 72). Campo vazio também é fora. */
export function horasForaDaFaixa(valor: string): boolean {
  const texto = valor.trim();
  if (!/^\d+$/.test(texto)) return true;
  const n = Number(texto);
  return n < HORAS_MIN || n > HORAS_MAX;
}

/**
 * Trocar de direção (ou de gatilho) com o prazo em horas: onde só se conta em dias, o
 * o número vira dias arredondando para CIMA (12h → 1 dia, 30h → 2 dias) — o
 * lembrete nunca sai antes do que a regra pedia. `convertido` liga o aviso.
 */
export function prazoAoTrocarDirecao(
  prazo: { valor: string; unidade: UnidadeDoPrazo },
  evento: string,
  novaDirecao: DirecaoDoSilencio,
): { valor: string; unidade: UnidadeDoPrazo; convertido: boolean } {
  if (prazo.unidade !== "horas" || unidadeEscolhivel(evento, novaDirecao)) {
    return { ...prazo, convertido: false };
  }
  const texto = prazo.valor.trim();
  if (!/^\d+$/.test(texto)) return { valor: prazo.valor, unidade: "dias", convertido: false };
  return {
    valor: String(Math.max(1, Math.ceil(Number(texto) / 24))),
    unidade: "dias",
    convertido: true,
  };
}

/**
 * Trocar a unidade no seletor Horas | Dias CONVERTE o número, para o prazo não
 * mudar de tamanho escondido (24 horas viravam 24 dias): horas → dias arredonda
 * para cima (`convertido` liga o aviso); dias → horas multiplica por 24, e o que
 * passar de 72 fica na tela com o erro da faixa — o Salvar trava, nada é cortado.
 */
export function prazoAoTrocarUnidade(
  valor: string,
  de: UnidadeDoPrazo,
  para: UnidadeDoPrazo,
): { valor: string; unidade: UnidadeDoPrazo; convertido: boolean } {
  const texto = valor.trim();
  if (de === para || !/^\d+$/.test(texto)) return { valor, unidade: para, convertido: false };
  const n = Number(texto);
  if (para === "dias") return { valor: String(Math.max(1, Math.ceil(n / 24))), unidade: "dias", convertido: true };
  return { valor: String(n * 24), unidade: "horas", convertido: false };
}

/** A mensagem da faixa, a mesma no campo e no Salvar recusado. */
export const MENSAGEM_DA_FAIXA_DE_HORAS = "Use um número inteiro de 12 a 72.";

/** O prazo em vigor é em horas e não passa na régua: o Salvar trava no cliente. */
export function prazoEmHorasInvalido(
  evento: string,
  direcao: DirecaoDoSilencio,
  unidade: UnidadeDoPrazo | undefined,
  valor: string,
): boolean {
  return unidadeEfetiva(evento, direcao, unidade) === "horas" && horasForaDaFaixa(valor);
}

/**
 * A janela que a tela entrega ao salvar, antes do `janelaNumaUnidadeSo`: em horas
 * vai `horas` com `dias: NaN` (o NaN faz o `janelaNumaUnidadeSo` ficar com as
 * horas e descartar um `dias` guardado); em dias, só `dias` (o mesmo descarta um
 * `horas` guardado). Campo vazio vira NaN e o schema recusa com a mensagem certa.
 */
export function janelaDaTela(valor: string, unidade: UnidadeDoPrazo): { dias: number; horas: number | null } {
  const n = valor.trim() === "" ? Number.NaN : Number(valor);
  // Em dias, `horas: null` apaga as horas guardadas no merge: sem ele, Dias + campo
  // vazio numa regra gravada em horas salvava as horas antigas em silêncio.
  return unidade === "horas" ? { dias: Number.NaN, horas: n } : { dias: n, horas: null };
}
