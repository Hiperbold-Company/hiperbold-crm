import { useSyncExternalStore } from "react";

/**
 * DE ONDE A PESSOA VEIO: Configurações.
 *
 * Aviso de agendamento é aba da Agenda e também item de Configurações no v2.
 * Quem chega pela Agenda vê as abas da Agenda; quem chega por Configurações
 * (índice ou coluna) continua com a coluna e a trilha de Configurações, senão
 * perde o caminho de volta. O clique num link de Configurações grava o destino
 * aqui; a moldura apaga quando a pessoa sai dele (`limparOrigemSeSaiu`).
 *
 * Só memória da aba do navegador: recarregar a página volta para a área da
 * tela. No servidor (e na hidratação) não há origem, então o HTML do servidor e
 * o primeiro render do cliente são iguais.
 */
let origem: string | null = null;
const ouvintes = new Set<() => void>();

function avisar() {
  for (const ouvir of ouvintes) ouvir();
}

export function marcarOrigemNasConfiguracoes(href: string): void {
  if (origem === href) return;
  origem = href;
  avisar();
}

/** Apaga a origem quando o caminho atual já não está sob ela. */
export function limparOrigemSeSaiu(estaSobOrigem: (origem: string) => boolean): void {
  if (origem !== null && !estaSobOrigem(origem)) {
    origem = null;
    avisar();
  }
}

export function lerOrigemNasConfiguracoes(): string | null {
  return origem;
}

function assinar(ouvir: () => void) {
  ouvintes.add(ouvir);
  return () => {
    ouvintes.delete(ouvir);
  };
}

export function useOrigemNasConfiguracoes(): string | null {
  return useSyncExternalStore(assinar, lerOrigemNasConfiguracoes, () => null);
}
