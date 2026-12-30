"use client";

import { useRedesign } from "@/lib/redesign/contexto";

/**
 * AS PEÇAS DO CHAT QUE O REDESIGN PINTA (item B4).
 *
 * A tela do Chat não foi copiada para uma versão nova: os componentes são os
 * mesmos, com os mesmos hooks, ações, permissões e `data-testid`. Com a chave
 * ligada, cada peça ganha um `data-rd-chat="<peça>"`, e é o bloco
 * `/* redesign: chat *\/` de `app/globals.css` (todo ele sob
 * `[data-redesign="ligado"]`) que a desenha como o protótipo v49.
 *
 * Desligada, `marca()` devolve `undefined` e o React não escreve atributo
 * nenhum: o DOM sai idêntico ao de antes, byte a byte.
 */
export type PecaDoChat =
  | "grade"
  | "lista"
  | "cabecalho-da-lista"
  | "mais-acoes"
  | "mais-acoes-lista"
  | "contato"
  | "contato-cartao"
  | "contato-avatar"
  | "contato-nome"
  | "contato-acoes"
  | "item-corpo"
  | "fila"
  | "buscar"
  | "titulo-da-lista"
  | "filtros"
  | "busca"
  | "abas"
  | "aba"
  | "aba-n"
  | "aba-menu"
  // fase 15 (oficial 1.132): o topo do Inbox no celular
  | "abrir-filtros"
  | "abrir-filtros-n"
  | "gaveta"
  | "gaveta-chip"
  | "gaveta-seletores"
  | "linha"
  | "caixa-linha"
  | "selecionar-todas"
  | "lista-itens"
  | "separador-dia"
  | "aba-folga"
  | "item"
  | "marca-aberta"
  | "avatar"
  | "ponto"
  | "nome"
  | "hora"
  | "previa"
  | "trecho-busca"
  | "trecho-busca-rotulo"
  | "trecho-busca-texto"
  | "nao-lidas"
  | "selos"
  | "conversa"
  | "barra-celular"
  | "cabecalho"
  | "identidade"
  | "nome-da-conversa"
  | "acoes"
  | "fio"
  | "dia"
  | "dia-linha"
  | "linha-busca"
  | "caixa-busca"
  | "seletores"
  | "bolha-linha"
  | "bolha"
  // oficial #5980: o anexo dentro do balão da mensagem agendada
  | "agendada-anexo"
  | "autor"
  | "rodape-da-bolha"
  | "nota-linha"
  | "nota"
  | "compositor"
  | "modos"
  | "nota-faixa"
  | "modo-responder"
  | "modo-nota"
  | "caixa"
  | "campo"
  | "travado"
  // várias conexões: a caixa travada no modo "só a conexão própria"
  | "conexao-trava"
  | "continua"
  | "continua-texto"
  | "continua-acao"
  | "conexao-aviso"
  | "ficha"
  | "ficha-topo"
  // oficial #5472: topo fixo da ficha (título, identidade, carteira, abas) e as
  // quatro abas Resumo / Negócio / Atividade / Acervo (só a partir de `lg`)
  | "ficha-fixo"
  | "ficha-identidade"
  | "ficha-abas"
  | "ficha-aba"
  | "ficha-painel"
  | "negocio-destaque"
  | "negocio-etapa"
  | "contato-cartao-acoes"
  | "ficha-titulo"
  | "ficha-seta"
  | "ficha-rodape"
  | "contato-dados"
  | "contato-par"
  | "contato-tags"
  | "tag-nova"
  | "secao-topo"
  | "anotacao-texto"
  | "anotacao-nova"
  | "anotacao-campo"
  | "negocio-unico"
  | "negocio-linha"
  | "campos-do-funil"
  // patch 2.10.x: Carteira compacta, Sobre a empresa e o contato em painel
  | "carteira"
  | "carteira-linha"
  | "carteira-salvar"
  | "empresa"
  // buscar dados da empresa (enriquecimento de leads)
  | "empresa-vazio"
  | "empresa-buscar"
  | "empresa-carregando"
  | "empresa-aviso"
  | "empresa-aviso-acao"
  | "empresa-rodape"
  | "empresa-fonte"
  | "empresa-atualizar"
  | "contato-painel"
  | "contato-painel-link"
  // fase 7 (oficial 1.143 a 1.167): barra de lote, chip de etiqueta, busca em
  // dois blocos, envio sem assinatura e aviso de ritmo do número
  | "lote"
  | "lote-acao"
  | "etiqueta"
  | "busca-bloco"
  | "busca-destaque"
  | "busca-mais"
  | "enviar"
  | "enviar-grupo"
  | "enviar-opcoes"
  | "aviso-ritmo"
  | "aviso-ritmo-barra"
  | "vazio";

export function useMarcaDoChat(): (peca: PecaDoChat) => PecaDoChat | undefined {
  const ligado = useRedesign();
  return (peca) => (ligado ? peca : undefined);
}

/** Quantas cores de avatar o protótipo tem (`--rd-chat-avatar-0..4`). */
export const CORES_DO_AVATAR = 5;

/**
 * A cor do avatar de um contato, estável pelo id: o mesmo contato tem a mesma
 * cor na lista, no cabeçalho e em qualquer recarga. Pura.
 */
export function corDoAvatar(id: string): number {
  let h = 0;
  for (let i = 0; i < id.length; i++) h = (h * 31 + id.charCodeAt(i)) | 0;
  return Math.abs(h) % CORES_DO_AVATAR;
}
