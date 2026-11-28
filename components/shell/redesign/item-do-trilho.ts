import { cn } from "@/lib/utils";

/**
 * Item do menu lateral da moldura nova: ícone com rótulo curto embaixo
 * (trilho recolhido, `.menu-item` do v49: 11px, 7px de respiro) ou em linha
 * (aberto, 14px). Compartilhado com as ferramentas que moram no trilho
 * (busca, avisos, tarefas vencidas), para que elas tenham a cara dos vizinhos.
 */
export function classeDoItemDoTrilho(aberto: boolean, ativo: boolean): string {
  return cn(
    "relative flex w-full items-center rounded-lg transition-colors focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring",
    aberto ? "gap-3 px-3 py-2 text-sm" : "flex-col gap-1 px-0 py-1.5 text-2xs font-medium",
    ativo
      ? "bg-accent-soft font-semibold text-accent"
      : "text-muted-foreground hover:bg-surface-elevated hover:text-foreground",
  );
}
