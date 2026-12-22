/**
 * No celular o diálogo e a gaveta não rolam para os lados. O teste só confere as
 * classes (o jsdom não calcula layout); a largura em si se confere pela tela.
 */
import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { Sheet, SheetContent, SheetTitle } from "@/components/ui/sheet";

vi.mock("@/hooks/i18n/useT", () => ({ useT: () => (texto: string) => texto }));

describe("largura de diálogo e gaveta", () => {
  it("o diálogo prende a coluna à própria largura e não rola no eixo X", () => {
    render(
      <Dialog open>
        <DialogContent aria-describedby={undefined}>
          <DialogTitle>Nova conversa</DialogTitle>
        </DialogContent>
      </Dialog>,
    );
    expect(screen.getByRole("dialog")).toHaveClass(
      "grid-cols-[minmax(0,1fr)]",
      "[&>*]:min-w-0",
      "overflow-x-hidden",
    );
  });

  it.each(["left", "right"] as const)("a gaveta %s não rola no eixo X", (lado) => {
    render(
      <Sheet open>
        <SheetContent side={lado} aria-describedby={undefined}>
          <SheetTitle>Ficha do contato</SheetTitle>
        </SheetContent>
      </Sheet>,
    );
    expect(screen.getByRole("dialog")).toHaveClass("overflow-x-hidden", "[&>*]:min-w-0");
  });

  it("a trava da gaveta sobrevive às classes que o Inbox passa para a Ficha", () => {
    render(
      <Sheet open>
        <SheetContent
          side="right"
          className="w-[min(22rem,90vw)] overflow-y-auto p-0"
          aria-describedby={undefined}
        >
          <SheetTitle>Ficha do contato</SheetTitle>
        </SheetContent>
      </Sheet>,
    );
    expect(screen.getByRole("dialog")).toHaveClass("overflow-x-hidden", "overflow-y-auto");
  });
});
