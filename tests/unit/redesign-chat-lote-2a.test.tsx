/**
 * Porte do oficial #4449/#5497/#5765 para o fork: os DOIS visuais continuam
 * funcionando. Com o redesign v2 ligado a moldura do Chat não muda (nenhuma
 * classe de tom/opacidade do oficial) e as peças novas ganham marca `rd(...)`;
 * desligado, entra igual ao oficial.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { cleanup, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { conversaDeExemplo } from "@/components/inbox/__fixtures__/conversa";
import type { ConversationsFilters } from "@/hooks/inbox/useConversationsRealtime";
import { ProvedorDoRedesign } from "@/lib/redesign/contexto";

vi.mock("@/hooks/channels/useChannelSessions", () => ({
  useChannelSessions: () => ({ data: [] }),
}));
vi.mock("@/hooks/ai/useAutomaticoAtivo", () => ({ useAutomaticoAtivo: () => ({ data: false }) }));

const { ConversationList } = await import("@/components/inbox/ConversationList");

const conv: { id: string } = {
  ...conversaDeExemplo.conversation,
  busca_em_mensagem: { trecho: "falamos de orçamento ontem", mensagem_id: "m1" },
} as never;

function lista(ligado: boolean, selecionados = new Set<string>()) {
  const Envolve = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={new QueryClient()}>
      {ligado ? <ProvedorDoRedesign ligado>{children}</ProvedorDoRedesign> : children}
    </QueryClientProvider>
  );
  return render(
    <Envolve>
      <ConversationList
        listQuery={
          {
            data: { pages: [{ data: [conv] }] },
            isPending: false,
            isError: false,
            hasNextPage: false,
            isFetchingNextPage: false,
            fetchNextPage: vi.fn(),
            refetch: vi.fn(),
          } as never
        }
        filters={{ search: "orçamento" } as ConversationsFilters}
        selectedId={null}
        onSelect={() => undefined}
        selecionados={selecionados}
        onAlternarSelecao={() => undefined}
        onSelecionarTodosVisiveis={() => undefined}
      />
    </Envolve>,
  );
}

afterEach(() => cleanup());

describe("Chat, lote 2A: os dois visuais", () => {
  it("v2: trecho da busca com marca própria e <mark>; sem classes de tom/opacidade do oficial", () => {
    const { container } = lista(true);
    expect(container.querySelector('[data-rd-chat="trecho-busca"]')).not.toBeNull();
    expect(container.querySelector('[data-rd-chat="trecho-busca-texto"] mark')?.textContent).toBe("orçamento");
    const caixaTodas = container.querySelector('[data-rd-chat="selecionar-todas"]') as HTMLElement;
    expect(caixaTodas.className).not.toContain("opacity-0");
    expect(container.querySelector(".group\\/lista")).toBeNull();
    expect(container.querySelector('[data-rd-chat="item"]')?.className).toContain("py-2.5");
  });

  it("v2: separador de dia leva a marca separador-dia", () => {
    const { container } = lista(true);
    expect(container.querySelector('[data-rd-chat="separador-dia"]')).not.toBeNull();
  });

  it("v2: com seleção em curso a lista publica data-rd-selecao=ligada", () => {
    const { container } = lista(true, new Set([conv.id]));
    expect(container.querySelector('[data-rd-chat="lista-itens"]')?.getAttribute("data-rd-selecao")).toBe("ligada");
  });

  it("antigo: nenhum atributo do redesign; trecho em negrito, caixa só no hover", () => {
    const { container } = lista(false);
    expect(container.querySelectorAll("[data-rd-chat]")).toHaveLength(0);
    expect(screen.getByTestId(`trecho-da-busca-${conv.id}`).querySelector("strong")?.textContent).toBe("orçamento");
    expect(screen.getByTestId(`selecao-em-lote-${conv.id}`).className).toContain("group-hover/linha:opacity-100");
    expect(container.querySelector(".group\\/lista")).not.toBeNull();
  });

  it("todo CSS novo desta fatia começa por [data-redesign=\"ligado\"]", () => {
    const css = readFileSync(join(process.cwd(), "app/globals.css"), "utf8");
    for (const marca of ["trecho-busca", "separador-dia"]) {
      const regras = css.split("\n").filter((l) => l.includes(`data-rd-chat="${marca}`) && l.trim().endsWith("{"));
      expect(regras.length).toBeGreaterThan(0);
      for (const r of regras) expect(r.trim().startsWith('[data-redesign="ligado"]')).toBe(true);
    }
  });
});
