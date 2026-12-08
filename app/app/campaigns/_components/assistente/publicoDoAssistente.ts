/**
 * Os três jeitos de escolher o público no assistente, sobre o MESMO estado do
 * formulário:
 *
 *   etiquetas → `comAlgumaTag`, `semTags`, `semInteracao`
 *   etapa     → `funilDoPublico`, `etapaDoPublico`
 *   lista     → `filtroSalvo.incluir_contatos` (contatos escolhidos à mão)
 *
 * Trocar entre etiquetas e etapa limpa só os critérios do modo que saiu; o
 * resto do filtro salvo (o que a tela não mostra) fica intacto. Entrar em
 * "Uma lista que eu escolho" é diferente: a lista é SÓ os escolhidos, então
 * todo critério de recorte sai — inclusive os que a tela não mostra
 * (`origens`, `responsaveis`…), senão a "lista" seguiria recortando por eles.
 */
import type { CamposDaCampanha } from "../camposDaCampanha";

export type ModoDoPublico = "etiquetas" | "etapa" | "lista";

/** O teto de contatos escolhidos à mão (o mesmo do servidor). */
export const MAXIMO_DE_ESCOLHIDOS = 5000;

export function escolhidosDaLista(c: CamposDaCampanha): string[] {
  const v = c.filtroSalvo.incluir_contatos;
  return Array.isArray(v) ? v.filter((id): id is string => typeof id === "string") : [];
}

export function comEscolhidos(c: CamposDaCampanha, ids: string[]): CamposDaCampanha {
  const resto = { ...c.filtroSalvo };
  delete resto.incluir_contatos;
  return { ...c, filtroSalvo: ids.length > 0 ? { ...resto, incluir_contatos: ids } : resto };
}

export function temAlgoNoModo(c: CamposDaCampanha, modo: ModoDoPublico): boolean {
  if (modo === "etiquetas") return [c.comAlgumaTag, c.semTags, c.semInteracao].some((v) => v.trim() !== "");
  if (modo === "etapa") return c.funilDoPublico !== "" || c.etapaDoPublico !== "";
  return escolhidosDaLista(c).length > 0;
}

export function limparModo(c: CamposDaCampanha, modo: ModoDoPublico): CamposDaCampanha {
  if (modo === "etiquetas") return { ...c, comAlgumaTag: "", semTags: "", semInteracao: "" };
  if (modo === "etapa") return { ...c, funilDoPublico: "", etapaDoPublico: "" };
  return comEscolhidos(c, []);
}

/** O modo de abertura: o primeiro que já tem algo (nada se perde ao abrir). */
export function modoInicial(c: CamposDaCampanha): ModoDoPublico {
  if (temAlgoNoModo(c, "etiquetas")) return "etiquetas";
  if (temAlgoNoModo(c, "etapa")) return "etapa";
  if (temAlgoNoModo(c, "lista")) return "lista";
  return "etiquetas";
}

/**
 * Os critérios de RECORTE do filtro de audiência — a mesma lista de
 * `temRecorte` em `lib/campanhas/audiencia.ts` (presa pela cerca
 * `publicoDoAssistente.recorte.test.ts`; replicada para o componente de tela não
 * puxar o módulo do servidor). Mudou lá, muda aqui.
 */
export const CRITERIOS_DE_RECORTE = [
  "com_todas_tags",
  "com_alguma_tag",
  "sem_tags",
  "funis",
  "etapas",
  "responsaveis",
  "situacoes_do_negocio",
  "origens",
  "sem_interacao_ha_dias",
  "com_interacao_ha_dias",
  "cadastrado_de",
  "cadastrado_ate",
] as const;

/**
 * Entrar no modo "Uma lista que eu escolho": tira do filtro salvo todo critério
 * de recorte e limpa os campos de etiquetas e de etapa. Ficam os escolhidos
 * (`incluir_contatos`) e o que não é recorte (exclusões, limite).
 */
export function entrarNaLista(c: CamposDaCampanha): CamposDaCampanha {
  const filtroSalvo = { ...c.filtroSalvo };
  for (const k of CRITERIOS_DE_RECORTE) delete filtroSalvo[k];
  return {
    ...c,
    filtroSalvo,
    comAlgumaTag: "",
    semTags: "",
    semInteracao: "",
    funilDoPublico: "",
    etapaDoPublico: "",
  };
}

/** Há algum critério de recorte no filtro que vai ao servidor (incluindo os que a tela não mostra)? */
export function temRecorteNoFiltro(filtro: Record<string, unknown>): boolean {
  return CRITERIOS_DE_RECORTE.some((k) => {
    const v = filtro[k];
    return Array.isArray(v) ? v.length > 0 : v !== null && v !== undefined && v !== "";
  });
}
