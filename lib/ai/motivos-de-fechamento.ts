/**
 * Os motivos com que o agente de IA encerra uma conversa (`crm_close_conversation`).
 *
 * Mora aqui, sem importar nada de servidor, porque dois lados leem a MESMA lista:
 * a ferramenta (`lib/mcp/tools/fechar-conversa.ts`), que valida o argumento, e o
 * cartão de confirmação (IA › Sugestões), que mostra o rótulo à equipe. Duas listas
 * divergiriam em silêncio: a tela mostraria código cru para o motivo novo.
 *
 * O motivo é uma LISTA FECHADA de códigos: vai para a auditoria, e texto livre do modelo
 * ali seria conteúdo da conversa (dado do cliente) num registro que a anonimização não alcança.
 */
export const MOTIVOS_DE_FECHAMENTO = ["resolvido", "cliente_agradeceu", "sem_resposta", "outro"] as const;
export type MotivoDeFechamento = (typeof MOTIVOS_DE_FECHAMENTO)[number];

/** Rótulo para a tela (chave pt-BR do dicionário; traduzido nas 5 línguas). */
export const ROTULO_DO_MOTIVO_DE_FECHAMENTO: Readonly<Record<MotivoDeFechamento, string>> = {
  resolvido: "Assunto resolvido",
  cliente_agradeceu: "Cliente agradeceu e encerrou",
  sem_resposta: "Cliente parou de responder",
  outro: "Outro motivo",
};

export function ehMotivoDeFechamento(valor: unknown): valor is MotivoDeFechamento {
  return typeof valor === "string" && (MOTIVOS_DE_FECHAMENTO as readonly string[]).includes(valor);
}

/**
 * O rótulo traduzido. Cada `t` recebe o texto LITERAL (a varredura da i18n lê as chamadas);
 * o `satisfies` do mapa acima e o `switch` exaustivo abaixo andam juntos — motivo novo sem
 * rótulo é erro de compilação.
 */
export function rotuloDoMotivoDeFechamento(motivo: MotivoDeFechamento, t: (texto: string) => string): string {
  switch (motivo) {
    case "resolvido":
      return t("Assunto resolvido");
    case "cliente_agradeceu":
      return t("Cliente agradeceu e encerrou");
    case "sem_resposta":
      return t("Cliente parou de responder");
    case "outro":
      return t("Outro motivo");
  }
}
