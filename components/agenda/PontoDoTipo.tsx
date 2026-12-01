import type { Agendamento } from "./tipos";

/**
 * O PONTO com a cor do TIPO do compromisso.
 *
 * O fundo e a faixa do bloco seguem sendo a cor da PESSOA (decisão da migration
 * 0186); o tipo é só este ponto. Sem cor (`corDoTipo` ausente) ou ocupação do
 * Google, não desenha nada. A borda usa o token de borda forte do tema, para o
 * ponto ler tanto sobre o fundo claro quanto sobre o escuro — e o NOME do tipo
 * está na legenda, porque cor nunca é o único portador de sentido.
 */
export function PontoDoTipo({ agendamento }: { agendamento: Agendamento }) {
  if (!agendamento.corDoTipo || agendamento.origem === "google_sync") return null;
  return (
    <span
      aria-hidden
      data-testid={`ponto-do-tipo-${agendamento.id}`}
      data-cor-do-tipo={agendamento.corDoTipo}
      className="absolute right-1 top-1 size-2 rounded-full border border-border-strong"
      style={{ backgroundColor: agendamento.corDoTipo }}
    />
  );
}
