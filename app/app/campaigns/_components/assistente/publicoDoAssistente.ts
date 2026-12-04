/**
 * Os três jeitos de escolher o público no assistente, sobre o MESMO estado do
 * formulário:
 *
 *   etiquetas → `comAlgumaTag`, `semTags`, `semInteracao`
 *   etapa     → `funilDoPublico`, `etapaDoPublico`
 *   lista     → `filtroSalvo.incluir_contatos` (contatos escolhidos à mão)
 *
 * Trocar de modo limpa só os critérios do modo que saiu; o resto do filtro
 * salvo (o que a tela não mostra) fica intacto.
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
