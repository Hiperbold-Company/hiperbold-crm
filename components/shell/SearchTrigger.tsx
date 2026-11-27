"use client";
import { useState } from "react";
import { useHotkeys } from "react-hotkeys-hook";
import { MagnifyingGlass } from "@/lib/ui/icons";
import { Button } from "@/components/ui/button";
import { useT } from "@/hooks/i18n/useT";
import { CommandPalette } from "@/components/shell/CommandPalette";
import { classeDoItemDoTrilho } from "@/components/shell/redesign/item-do-trilho";

/**
 * `trilho`: a busca como item do menu lateral da moldura nova (ícone com o
 * rótulo embaixo). Sem ele, o botão de sempre do topo — DOM inalterado.
 */
export function SearchTrigger({ trilho }: { trilho?: { aberto: boolean } } = {}) {
  const t = useT();
  const [open, setOpen] = useState(false);

  // `enableOnFormTags`: o atalho precisa funcionar com o cursor dentro do
  // composer do inbox, que é onde o operador passa o dia.
  useHotkeys("mod+k", () => setOpen(true), { preventDefault: true, enableOnFormTags: true });

  if (trilho) {
    return (
      <>
        <button
          type="button"
          aria-label={`${t("Buscar")} (⌘K)`}
          title={`${t("Buscar")} (⌘K)`}
          data-testid="busca-no-trilho"
          className={classeDoItemDoTrilho(trilho.aberto, open)}
          onClick={() => setOpen(true)}
        >
          <MagnifyingGlass size={20} aria-hidden />
          <span className={trilho.aberto ? "flex-1 text-left" : "max-w-full truncate"}>{t("Buscar")}</span>
          {trilho.aberto && (
            <kbd className="rounded-md border bg-muted px-1.5 py-0.5 text-2xs">⌘K</kbd>
          )}
        </button>
        <CommandPalette open={open} onOpenChange={setOpen} />
      </>
    );
  }

  return (
    <>
      <Button
        variant="outline"
        size="sm"
        className="gap-2 text-muted-foreground"
        onClick={() => setOpen(true)}
      >
        <MagnifyingGlass size={14} aria-hidden />
        <span className="max-md:sr-only">{t("Buscar...")}</span>
        <kbd className="ml-2 hidden md:inline rounded-md border bg-muted px-1.5 py-0.5 text-2xs">⌘K</kbd>
      </Button>
      <CommandPalette open={open} onOpenChange={setOpen} />
    </>
  );
}
