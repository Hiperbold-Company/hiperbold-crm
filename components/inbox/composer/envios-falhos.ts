import type { RepeticaoEscolhida } from "@/hooks/inbox/useMensagensAgendadas";
import type { MencaoEscolhida } from "@/lib/notifications/mentions";

/**
 * O TEXTO DOS ENVIOS QUE FALHARAM, por conversa. Só em memória.
 *
 * Fica fora do componente porque o compositor é remontado a cada troca de
 * conversa (a `key` do `InboxLayout`): a falha que chega depois da troca não
 * pode se perder, nem cair no campo de outra conversa.
 */
export interface EnvioFalho {
  /** Ordem em que foi enviado, para voltar ao campo nessa ordem. */
  ordem: number;
  texto: string;
  mencoes: MencaoEscolhida[];
  nota: boolean;
  /** O envio era sem assinatura: o texto volta com a mesma escolha. */
  semAssinatura?: boolean;
  /** Presente quando o envio era um agendamento. */
  agenda?: { quando: Date; repeticao?: RepeticaoEscolhida | null };
}

/** O que já voltou ao campo desde o último envio daquela conversa. */
const filas = new Map<string, { itens: EnvioFalho[]; mencoes: MencaoEscolhida[] }>();
/** Falhas de conversa que não está aberta. */
const pendentes = new Map<string, EnvioFalho[]>();
const ouvintes = new Map<string, (falha: EnvioFalho) => void>();
let proximaOrdem = 0;

/** Um envio novo leva junto o que já estava no campo: a fila recomeça. */
export function novoEnvio(conversationId: string): number {
  filas.delete(conversationId);
  return proximaOrdem++;
}

export function entregarFalha(conversationId: string, falha: EnvioFalho): void {
  const ouvinte = ouvintes.get(conversationId);
  if (ouvinte) ouvinte(falha);
  else pendentes.set(conversationId, [...(pendentes.get(conversationId) ?? []), falha]);
}

/** O compositor aberto na conversa recebe as falhas, inclusive as que esperavam. */
export function ouvirFalhas(conversationId: string, ouvinte: (falha: EnvioFalho) => void): () => void {
  ouvintes.set(conversationId, ouvinte);
  const esperando = pendentes.get(conversationId) ?? [];
  pendentes.delete(conversationId);
  esperando.forEach(ouvinte);
  return () => {
    if (ouvintes.get(conversationId) === ouvinte) ouvintes.delete(conversationId);
  };
}

/**
 * O novo conteúdo do campo: os que falharam, na ordem de envio, e o rascunho por
 * último. A ordem só é refeita se o campo ainda traz intacto o que foi
 * restaurado; editado ou apagado, o texto da pessoa vale como está e a falha
 * nova entra na frente.
 */
export function recompor(conversationId: string, atual: string, falha: EnvioFalho) {
  const anterior = filas.get(conversationId) ?? { itens: [], mencoes: [] };
  const prefixo = anterior.itens.map((item) => item.texto).join("\n");
  const intacto = !prefixo || atual === prefixo || atual.startsWith(`${prefixo}\n`);
  const rascunho = intacto ? atual.slice(prefixo.length).replace(/^\n/, "") : atual;
  const itens = intacto
    ? [...anterior.itens, falha].sort((a, b) => a.ordem - b.ordem)
    : [falha, ...anterior.itens];
  const restaurado = intacto ? itens.map((item) => item.texto).join("\n") : falha.texto;
  // Cópias, na ordem da fila: o `embutirMencoes` pareia ocorrência e escolha por
  // ordem. Sem `inicio`: o texto passou por edições e a posição não acompanha.
  const mencoes = itens.flatMap((item) => item.mencoes.map(({ id, nome }) => ({ id, nome })));
  filas.set(conversationId, { itens, mencoes });
  return {
    texto: rascunho ? `${restaurado}\n${rascunho}` : restaurado,
    mencoes,
    mencoesAnteriores: anterior.mencoes,
  };
}
