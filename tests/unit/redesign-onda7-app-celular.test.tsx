/**
 * APP NO CELULAR NA ONDA 7 — igual ao protótipo v49 (AppCelular.dc.html), para quem abre no
 * computador: "Instalar no celular" com QR do endereço, abas iPhone/Android e passos; "Avisos no
 * celular". Desligado, a caixa de sempre ("Abra este endereço no celular...").
 *
 * Falta dado/rota: o interruptor de avisos (os avisos se ligam em Notificações; o cartão leva até
 * lá). "Aparelhos conectados" e "Enviar aviso de teste" existem (migration 1036). Nada é inventado. NÃO prova a aparência.
 */
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const redesign = vi.hoisted(() => ({ ligado: false }));

vi.mock("next/link", () => ({
  default: ({ href, children, ...r }: { href: string; children: ReactNode }) => (
    <a href={href} {...r}>
      {children}
    </a>
  ),
}));
vi.mock("@/lib/redesign/chave", () => ({ redesignNaRequisicao: async () => redesign.ligado }));
vi.mock("@/lib/auth/server", () => ({ requireAuth: async () => ({ id: "u1", idioma: "pt-BR" }) }));
// Borda do navegador: registrar o service worker (jsdom não tem).
vi.mock("@/lib/notifications/service_worker", () => ({ ensureNotifyServiceWorker: async () => ({}) }));

import AplicativoPage from "@/app/app/settings/aplicativo/page";
import { AplicativoNoCelular } from "@/app/app/settings/aplicativo/_client";
import { ProvedorDoRedesign } from "@/lib/redesign/contexto";

beforeEach(() => {
  Object.defineProperty(window, "isSecureContext", { value: true, configurable: true });
  window.matchMedia = ((q: string) => ({
    matches: false,
    media: q,
    addEventListener: () => {},
    removeEventListener: () => {},
    addListener: () => {},
    removeListener: () => {},
    onchange: null,
    dispatchEvent: () => false,
  })) as typeof window.matchMedia;
});
afterEach(cleanup);

function tela(ligado: boolean) {
  return render(
    <ProvedorDoRedesign ligado={ligado}>
      <AplicativoNoCelular />
    </ProvedorDoRedesign>,
  );
}

describe("App no celular — onda 7", () => {
  it("desligado: a caixa de sempre, sem QR nem marca do redesign", async () => {
    const { container } = tela(false);
    const caixa = await screen.findByTestId("app-outro");
    expect(caixa.textContent).toContain("Abra este endereço no celular.");
    expect(container.querySelector("[data-rd-ajustes]")).toBeNull();
    expect(screen.queryByRole("tab")).toBeNull();
  });

  it("ligado: cartão 'Instalar no celular' com QR do endereço, abas e passos do iPhone", async () => {
    tela(true);
    const instalar = (await screen.findByRole("region", { name: "Instalar no celular" })) as HTMLElement;
    expect(within(instalar).getByText("Aponte a câmera do celular para instalar")).toBeTruthy();
    expect(within(instalar).getByText(window.location.origin)).toBeTruthy();
    await waitFor(() => expect(instalar.querySelector('[role="img"] img')?.getAttribute("src")).toMatch(/^data:image\/svg\+xml/));
    expect(within(instalar).getAllByRole("tab").map((t) => t.textContent)).toEqual(["iPhone", "Android"]);
    expect(within(instalar).getByRole("tab", { name: "iPhone" }).getAttribute("aria-selected")).toBe("true");
    expect(within(instalar).getAllByRole("listitem")).toHaveLength(4);
    expect(within(instalar).getByText("Escolha Adicionar à Tela de Início.")).toBeTruthy();
  });

  it("ligado: a aba Android troca os passos", async () => {
    tela(true);
    const instalar = (await screen.findByRole("region", { name: "Instalar no celular" })) as HTMLElement;
    fireEvent.click(within(instalar).getByRole("tab", { name: "Android" }));
    expect(within(instalar).getByRole("tab", { name: "Android" }).getAttribute("aria-selected")).toBe("true");
    expect(within(instalar).getAllByRole("listitem")).toHaveLength(3);
    expect(within(instalar).queryByText("Escolha Adicionar à Tela de Início.")).toBeNull();
  });

  it("ligado: 'Avisos no celular' leva a Notificações e traz os aparelhos e o aviso de teste, sem interruptor", async () => {
    tela(true);
    const avisos = (await screen.findByRole("region", { name: "Avisos no celular" })) as HTMLElement;
    expect(within(avisos).getByRole("link", { name: "Ligar os avisos em Notificações" }).getAttribute("href")).toBe(
      "/app/settings/notifications",
    );
    // Os aparelhos e o aviso de teste chegaram com a migration 1036 (rota própria, só da pessoa).
    expect(screen.getByRole("heading", { name: "Aparelhos conectados" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Enviar aviso de teste" })).toBeTruthy();
    // O interruptor continua fora: ligar os avisos é em Notificações.
    expect(screen.queryByRole("switch")).toBeNull();
  });

  it("a página: ligado troca a frase e marca a faixa; desligado fica como era", async () => {
    redesign.ligado = true;
    const { container } = render(await AplicativoPage());
    expect(
      screen.getByText("Instale o sistema no celular e receba os avisos das conversas mesmo com o app fechado."),
    ).toBeTruthy();
    expect(container.querySelector('[data-rd-faixa="tela"] > [data-rd-faixa="cabecalho"]')).toBeTruthy();
    cleanup();
    redesign.ligado = false;
    const off = render(await AplicativoPage());
    expect(screen.getByText("Instale o sistema na tela de início do celular e receba os avisos.")).toBeTruthy();
    expect(off.container.querySelector("[data-rd-faixa]")).toBeNull();
    expect(off.container.querySelector("[data-rd-ajustes]")).toBeNull();
  });
});
