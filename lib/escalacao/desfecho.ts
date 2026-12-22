/**
 * Como um caso da IA terminou e quanto tempo levou — texto de gente, não enum.
 *
 * O desfecho sai do `status` final do caso (as transições de `human-cases.ts`
 * já refletem a ação humana: `resolved` -> concluído, `escalate` -> escalated,
 * `need_lead_info` -> awaiting_lead). Status que este build não conhece cai no
 * genérico: vocabulário que chega do banco nunca derruba a tela.
 */

/** Os três status finais: o que o gatilho "Caso encerrado na Central" das automações oferece. */
export const DESFECHO_FINAL_DO_CASO = {
  resolved: "Resolvido",
  escalated: "Passou para atendimento humano",
  cancelled: "Encerrado sem necessidade",
} as const;

const DESFECHO_POR_STATUS: Record<string, string> = {
  awaiting_human: "Em andamento, aguardando você",
  awaiting_lead: "Em andamento, aguardando o cliente",
  ...DESFECHO_FINAL_DO_CASO,
};

export function desfechoDoCaso(status: string): string {
  return DESFECHO_POR_STATUS[status] ?? "Em andamento";
}

export interface DuracaoDoCaso {
  /** `true` quando o caso ainda não fechou: a tela diz "aberto há X". */
  aberto: boolean;
  /** Segundos de `opened_at` até `closed_at` (ou até `agora`, se aberto). Nunca negativo. */
  segundos: number;
}

export function duracaoDoCaso(
  caso: { opened_at: string; closed_at?: string | null },
  agora: Date,
): DuracaoDoCaso {
  const inicio = new Date(caso.opened_at).getTime();
  const aberto = !caso.closed_at;
  const fim = aberto ? agora.getTime() : new Date(caso.closed_at as string).getTime();
  const segundos = Math.max(0, Math.round((fim - inicio) / 1000));
  return { aberto, segundos: Number.isFinite(segundos) ? segundos : 0 };
}
