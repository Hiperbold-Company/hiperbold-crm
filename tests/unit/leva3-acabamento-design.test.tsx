/**
 * LEVA 3 — acabamento de design contra o protótipo v49 (pedido do chat principal
 * depois da conferência de 01/12):
 *
 * - item 4: cartão "Depende do plano" sem o recurso no plano = selo âmbar com
 *   cadeado "Disponível no {plano}", fundo cinza (data-trancado) e ícone próprio
 *   por recurso; com o recurso no plano, "Incluído no seu plano" e sem "Ver planos";
 * - item 5: a chave "IA aplica sozinha" diz "Sim"/"Não" ao lado, como o v49;
 * - item 6: a linha do tempo do negócio marca a ação da IA NA LINHA DO AUTOR
 *   ("IA · Recepção"), sem repetir o nome do agente ao lado do título.
 *
 * NÃO prova a aparência: jsdom não pinta. A prova visual está nas capturas.
 */
import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { ProvedorDoRedesign } from "@/lib/redesign/contexto";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: vi.fn(), replace: vi.fn(), push: vi.fn() }),
  usePathname: () => "/app",
  useSearchParams: () => new URLSearchParams(""),
}));

import { CartaoDoPlanoExigido } from "@/components/recursos-opcionais/CartaoDoPlanoExigido";
import { RECURSOS_DO_PLANO } from "@/lib/recursos-opcionais/plano-exigido";
import { ChaveIaAplica } from "@/app/app/settings/tags/_ia-aplica";
import { LeadTimeline } from "@/components/kanban/LeadTimeline";
import type { TimelineItemView } from "@/lib/types/contacts";

afterEach(cleanup);

describe("item 4 — cartão do plano exigido", () => {
  const api = RECURSOS_DO_PLANO.find((r) => r.recurso === "api")!;

  it("fora do plano: selo com cadeado 'Disponível no Max', cartão trancado e 'Ver planos'", () => {
    const { container } = render(
      <ul>
        <CartaoDoPlanoExigido item={api} selo={{ tipo: "disponivel_no_plano", plano: "Max" }} idioma="pt-BR" />
      </ul>,
    );
    const cartao = container.querySelector("li")!;
    expect(cartao.getAttribute("data-trancado")).toBe("true");
    const selo = within(cartao).getByText("Disponível no Max");
    expect(selo.closest("[data-rd-ajustes='selo-plano']")?.querySelector("svg")).toBeTruthy();
    expect(within(cartao).queryByText(/Disponível no plano/)).toBeNull();
    expect(within(cartao).getByRole("link", { name: /Ver planos/ })).toBeTruthy();
  });

  it("no plano: 'Incluído no seu plano', sem cadeado nem 'Ver planos', cartão não trancado", () => {
    const { container } = render(
      <ul>
        <CartaoDoPlanoExigido item={api} selo={{ tipo: "incluido" }} idioma="pt-BR" />
      </ul>,
    );
    const cartao = container.querySelector("li")!;
    expect(cartao.getAttribute("data-trancado")).toBeNull();
    expect(within(cartao).getByText("Incluído no seu plano")).toBeTruthy();
    expect(within(cartao).queryByRole("link", { name: /Ver planos/ })).toBeNull();
  });

  it("cada recurso tem o seu ícone (não a engrenagem genérica para todos)", () => {
    const icones = RECURSOS_DO_PLANO.map((item) => {
      const { container, unmount } = render(
        <ul>
          <CartaoDoPlanoExigido item={item} selo={{ tipo: "incluido" }} idioma="pt-BR" />
        </ul>,
      );
      const marca = container.querySelector("[data-icone-recurso]")?.getAttribute("data-icone-recurso");
      unmount();
      return marca;
    });
    expect(icones).toEqual(RECURSOS_DO_PLANO.map((r) => r.recurso));
  });
});

describe("item 5 — chave 'IA aplica sozinha' com Sim/Não", () => {
  it("ligada diz Sim; desligada diz Não", () => {
    const { unmount } = render(<ChaveIaAplica tag="orçamento" ligado idioma="pt-BR" />);
    expect(screen.getByText("Sim")).toBeTruthy();
    expect(screen.getByRole("switch", { name: /IA aplica sozinha: orçamento/ })).toBeTruthy();
    unmount();
    render(<ChaveIaAplica tag="orçamento" ligado={false} idioma="pt-BR" />);
    expect(screen.getByText("Não")).toBeTruthy();
  });
});

describe("item 6 — ação da IA marcada na linha do autor", () => {
  const item = {
    id: "a1",
    lead_id: "l1",
    type: "stage_changed",
    performed_at: "2026-12-01T19:14:00Z",
    created_at: "2026-12-01T19:14:00Z",
    actor_kind: "ai",
    actor_agent_id: "ag1",
    actor_agent_name: "Recepção",
    actor_user_name: null,
    reason: null,
    payload: {},
  } as unknown as TimelineItemView;

  it("o selo IA fica na linha do autor, e o nome do agente aparece uma vez só", () => {
    const { container } = render(
      <ProvedorDoRedesign ligado>
        <LeadTimeline leadId="l1" itens={[item]} chegouAoVivo={new Set()} isLoading={false} isError={false} />
      </ProvedorDoRedesign>,
    );
    const selo = container.querySelector("[data-selo-ia]")!;
    expect(selo).toBeTruthy();
    const linhaDoAutor = selo.closest("p")!;
    expect(linhaDoAutor.textContent).toMatch(/IA\s*·\s*Recepção/);
    const total = (container.textContent?.match(/Recepção/g) ?? []).length;
    expect(total).toBe(1);
  });
});
