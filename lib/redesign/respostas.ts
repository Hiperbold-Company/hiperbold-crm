/**
 * RESPOSTAS RÁPIDAS NO REDESIGN (onda 7) — as regras puras da tela de duas
 * colunas do protótipo v49 (`RespostasRapidas.dc.html`).
 *
 * As peças ganham `data-rd-respostas="<peça>"` e o bloco `/* redesign:
 * respostas *\/` de `app/globals.css` (todo sob `[data-redesign="ligado"]`) as
 * desenha. Desligada, a tela de sempre não monta nada disto.
 */

/** A aba da lista: as minhas (sou o dono) ou as da equipe (o resto que a RLS me mostra). */
export type AbaDeRespostas = "minhas" | "equipe";

/** O filtro de pasta: todas, uma pasta (id do grupo) ou as sem pasta. */
export type FiltroDePasta = "todas" | "sem" | { grupoId: string };

interface RespostaFiltravel {
  id: string;
  title: string;
  body: string;
  shortcut: string | null;
  owner_user_id: string | null;
  grupo_id?: string | null;
}

/** Minhas = o dono sou eu. Compartilhada (dono `null`) e de colega caem em "Da equipe". */
export function abaDa(resposta: Pick<RespostaFiltravel, "owner_user_id">, eu: string): AbaDeRespostas {
  return resposta.owner_user_id === eu ? "minhas" : "equipe";
}

function semAcento(texto: string): string {
  return texto.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();
}

/** O atalho como a tela o mostra: `/oi`, sem duplicar a barra se o dado já a tiver. */
export function atalhoVisivel(atalho: string | null | undefined): string {
  const limpo = (atalho ?? "").trim().replace(/^\/+/, "");
  return limpo ? `/${limpo}` : "";
}

/**
 * As respostas que a lista mostra: a aba, a pasta e a busca (título, atalho ou
 * texto, sem acento nem caixa). A ORDEM é a que veio — filtrar não reordena.
 */
export function filtrarRespostas<T extends RespostaFiltravel>(
  respostas: readonly T[],
  opcoes: { eu: string; aba: AbaDeRespostas; pasta: FiltroDePasta; busca: string; gruposConhecidos: ReadonlySet<string> },
): T[] {
  const q = semAcento(opcoes.busca.trim());
  return respostas.filter((r) => {
    if (abaDa(r, opcoes.eu) !== opcoes.aba) return false;
    const grupo = r.grupo_id && opcoes.gruposConhecidos.has(r.grupo_id) ? r.grupo_id : null;
    if (opcoes.pasta === "sem" && grupo !== null) return false;
    if (typeof opcoes.pasta === "object" && grupo !== opcoes.pasta.grupoId) return false;
    if (q && !semAcento(`${r.title} ${atalhoVisivel(r.shortcut)} ${r.body}`).includes(q)) return false;
    return true;
  });
}

interface Soltura {
  draggableId: string;
  source: { droppableId: string; index: number };
  destination: { droppableId: string; index: number } | null;
}

/**
 * O ARRASTO NA LISTA FILTRADA, traduzido para a seção inteira.
 *
 * O `aoSoltar` da tela lê `source.index`/`destination.index` contra a SEÇÃO
 * inteira (ou a lista plana). No redesign a lista visível é um recorte dela (a
 * aba esconde as respostas da equipe), e o índice que o arrasto entrega é o do
 * recorte. Aqui ele vira o índice na seção: a linha solta antes do vizinho
 * visível que ficou à direita dela — ou logo depois do último visível, quando
 * ela vai para o fim do recorte.
 *
 * Devolve `null` quando não há o que mover (soltou fora, ou no mesmo lugar).
 */
export function soltarNaSecao(soltura: Soltura, visiveis: readonly string[], secao: readonly string[]): Soltura | null {
  const { draggableId, destination } = soltura;
  if (!destination) return null;
  // Mesmo lugar no recorte: nada mudou para quem olha a lista.
  if (destination.droppableId === soltura.source.droppableId && destination.index === soltura.source.index) return null;
  const origem = secao.indexOf(draggableId);
  if (origem < 0) return null;
  const visiveisSem = visiveis.filter((id) => id !== draggableId);
  const secaoSem = secao.filter((id) => id !== draggableId);
  let destino: number;
  if (destination.index < visiveisSem.length) {
    destino = secaoSem.indexOf(visiveisSem[destination.index]!);
  } else if (visiveisSem.length > 0) {
    destino = secaoSem.indexOf(visiveisSem[visiveisSem.length - 1]!) + 1;
  } else {
    destino = secaoSem.length;
  }
  if (destino < 0) return null;
  if (destino === origem) return null;
  return {
    draggableId,
    source: { droppableId: soltura.source.droppableId, index: origem },
    destination: { droppableId: destination.droppableId, index: destino },
  };
}
