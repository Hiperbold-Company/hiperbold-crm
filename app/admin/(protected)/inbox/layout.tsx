import type { ReactNode } from "react";
import { redesignNaRequisicao } from "@/lib/redesign/chave";
import { InboxList } from "./_components/InboxList";

/**
 * 3-column layout: list (360px fixed) | thread (flex) | side panel (320px fixed)
 * List is always visible. Thread+side are rendered by child pages via `children`.
 *
 * Com o redesign ligado o cabeçalho (título, busca, chips) é a faixa de ponta a
 * ponta e mora em `InboxList`, que então também desenha lista + conversa abaixo
 * dela (o estado da busca é dele). Desligado, o DOM é o de sempre.
 */
export default async function AdminInboxLayout({ children }: { children: ReactNode }) {
  if (await redesignNaRequisicao()) {
    return <InboxList filhos={children} />;
  }
  return (
    <div className="flex h-full w-full overflow-hidden">
      {/* ── Conversation list — fixed 360px ── */}
      <aside className="flex h-full w-[360px] shrink-0 flex-col border-r border-border">
        <InboxList />
      </aside>

      {/* ── Thread + side panel area ── */}
      <div className="flex min-w-0 flex-1 overflow-hidden">
        {children}
      </div>
    </div>
  );
}
