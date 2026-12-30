"use client";

import type { MouseEvent, ReactNode, RefObject } from "react";

import { useT } from "@/hooks/i18n/useT";
import { Sheet, SheetContent, SheetTitle } from "@/components/ui/sheet";

/**
 * O "⋮" DO CABEÇALHO DA CONVERSA NO CELULAR: a folha de baixo com todas as ações
 * que não cabem na linha do nome.
 *
 * Quem DESENHA cada ação continua sendo o `ConversationHeader`: aqui só entra a
 * moldura (lista de linhas com ícone e nome, 48px de altura).
 *
 * `onFechar` desmonta a folha na hora, sem animação de saída. É de propósito: a
 * busca abre com o foco no campo, e uma folha ainda na tela puxaria o foco de
 * volta para si, sem o teclado do celular subir.
 */
export function FolhaDeAcoes({
  onFechar,
  gatilhoRef,
  canal,
  selos,
  children,
}: {
  onFechar: () => void;
  gatilhoRef: RefObject<HTMLButtonElement | null>;
  /** Por onde a conversa entrou: o logo e o nome da conexão. */
  canal?: ReactNode;
  /** O estado da conversa: selos que saíram da linha do nome. */
  selos?: ReactNode;
  children: ReactNode;
}) {
  const t = useT();
  return (
    <Sheet open onOpenChange={(aberta) => !aberta && onFechar()}>
      <SheetContent
        side="bottom"
        aria-describedby={undefined}
        data-testid="folha-de-acoes"
        className="flex max-h-[85dvh] flex-col gap-0 overflow-y-auto overscroll-contain rounded-t-xl px-2 pt-4 pb-[max(0.75rem,env(safe-area-inset-bottom))]"
        onCloseAutoFocus={(e) => {
          // A ação pode já ter levado o foco para outro lugar (o campo da busca,
          // a confirmação de Fechar): nesse caso ele fica onde está.
          e.preventDefault();
          const atual = document.activeElement;
          if (!atual || atual === document.body) gatilhoRef.current?.focus();
        }}
      >
        <div className="flex flex-wrap items-center gap-1.5 px-3 pr-12">
          <SheetTitle className="text-base">{t("Mais ações")}</SheetTitle>
          {selos}
        </div>
        <div className="flex min-w-0 items-center gap-1.5 px-3 pt-1 pb-2 empty:hidden">{canal}</div>
        {children}
      </SheetContent>
    </Sheet>
  );
}

/**
 * Uma linha da folha. O botão vem pronto do cabeçalho; a linha só o estica.
 *
 * `onEscolher` fecha a folha quando a ação é da própria linha. Ações que trazem
 * o diálogo DELAS (Convidar, Vídeo, Ensinar, Reservar) ficam sem ele: fechar a
 * folha desmontaria o diálogo que acabou de abrir. Ele abre por cima e a folha
 * volta quando ele fecha.
 */
export function LinhaDaFolha({ onEscolher, children }: { onEscolher?: () => void; children: ReactNode }) {
  const aoClicar = (e: MouseEvent<HTMLDivElement>) => {
    const alvo = (e.target as Element).closest("button, a, [role=menuitem]");
    // O gatilho de um menu (Lembrar) só abre o menu; quem fecha é a escolha nele.
    if (alvo && alvo.getAttribute("aria-haspopup") !== "menu") onEscolher?.();
  };
  return (
    <div
      onClick={onEscolher ? aoClicar : undefined}
      className="flex min-w-0 shrink-0 flex-col empty:hidden [&>[data-slot=button]]:shrink-0 [&_[data-slot=button]]:h-12 [&_[data-slot=button]]:w-full [&_[data-slot=button]]:min-w-0 [&_[data-slot=button]]:justify-start [&_[data-slot=button]]:gap-3! [&_[data-slot=button]]:border-0 [&_[data-slot=button]]:bg-transparent [&_[data-slot=button]]:px-3 [&_[data-slot=button]]:text-base [&_[data-slot=button]]:font-normal [&_[data-slot=button]]:text-foreground [&_[data-slot=button]]:shadow-none [&_[data-slot=button]_svg]:mr-0 [&_[data-slot=button]_svg]:size-5 [&_[data-slot=button]_svg]:shrink-0"
    >
      {children}
    </div>
  );
}
