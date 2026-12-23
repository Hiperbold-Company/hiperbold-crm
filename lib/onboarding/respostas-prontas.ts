/**
 * A escolha do modelo de respostas prontas no primeiro acesso: tipos de negócio oferecidos, idioma do
 * texto e o destino do atalho repetido. Sem banco e sem rede.
 */
import type { OnboardingState } from "@/lib/schemas/onboarding";
import { RESPOSTAS_POR_TIPO, type IdiomaDoModelo, type RespostaDoModelo } from "./respostas-prontas-conteudo";

/** Na ordem da tela. `id` é o de `PACOTES`; o rótulo passa pelo `t()`. */
export const TIPOS_DE_NEGOCIO = [
  { id: "clinica", rotulo: "Clínica" },
  { id: "imobiliaria", rotulo: "Imobiliária" },
  { id: "servicos", rotulo: "Serviços" },
  { id: "curso", rotulo: "Curso" },
  { id: "loja", rotulo: "Loja" },
  { id: "generico", rotulo: "Outro" },
] as const;

/** Texto do modelo só existe em três idiomas; qualquer outro lê em inglês. */
export function idiomaDoModelo(idioma: string): IdiomaDoModelo {
  const base = idioma.slice(0, 2).toLowerCase();
  return base === "pt" || base === "es" ? base : "en";
}

export function respostasDoTipo(tipo: string, idioma: string): readonly RespostaDoModelo[] {
  return (RESPOSTAS_POR_TIPO[tipo] ?? RESPOSTAS_POR_TIPO.generico)![idiomaDoModelo(idioma)];
}

/** O convite some depois que a pessoa aplicou ou disse "Agora não". */
export function convidarParaRespostas(state: OnboardingState): boolean {
  return !state.respostas_prontas;
}

/** O atalho como o banco o guarda: sem a barra. */
export function semBarra(atalho: string | null | undefined): string {
  return (atalho ?? "").trim().replace(/^\/+/, "").trim();
}

/**
 * Tira o atalho de quem repetiria um que já existe (da empresa ou de outra resposta do mesmo lote).
 * A resposta é criada do mesmo jeito; só o atalho fica de fora, e a conta vai para o aviso.
 */
export function resolverAtalhos<T extends { atalho: string }>(
  escolhidas: readonly T[],
  existentes: Iterable<string | null>,
): { itens: Array<T & { atalho: string }>; semAtalho: number } {
  const usados = new Set<string>();
  for (const e of existentes) if (e) usados.add(semBarra(e).toLowerCase());
  let semAtalho = 0;
  const itens = escolhidas.map((item) => {
    const atalho = semBarra(item.atalho);
    if (!atalho) return { ...item, atalho: "" };
    const chave = atalho.toLowerCase();
    if (usados.has(chave)) {
      semAtalho += 1;
      return { ...item, atalho: "" };
    }
    usados.add(chave);
    return { ...item, atalho };
  });
  return { itens, semAtalho };
}
