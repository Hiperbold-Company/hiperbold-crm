/**
 * Assinar pela Stripe (D-253) no tema v2: cabeçalho das configurações e cada
 * plano no cartão de plano. Com a chave desligada, nenhuma marca: o DOM de antes.
 */
import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { ProvedorDoRedesign } from "@/lib/redesign/contexto";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: vi.fn(), push: vi.fn(), refresh: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
  usePathname: () => "/app/settings/plano/assinar",
}));
vi.mock("@/lib/api/client", () => ({ apiClient: { post: vi.fn(), get: vi.fn() } }));

import { AssinarPelaStripeClient } from "@/app/app/settings/plano/assinar/_stripe-client";
import type { DadosDaAssinaturaPelaStripe } from "@/app/app/settings/plano/assinar/_dados-stripe";

const dados: DadosDaAssinaturaPelaStripe = {
  provedor: "stripe",
  stripeDisponivel: true,
  planos: [
    { code: "pro", name: "Pro", usd: { monthly: 3900, semiannual: null, yearly: null }, temPrecoUsd: true },
    { code: "max", name: "Max", usd: { monthly: 5900, semiannual: null, yearly: null }, temPrecoUsd: true },
  ],
  planoAtualCode: null,
  assinaturaAtivaPelaStripe: false,
  leituraFalhou: false,
};

const montar = (ligado: boolean) => {
  const miolo = <AssinarPelaStripeClient {...dados} />;
  return render(ligado ? <ProvedorDoRedesign ligado>{miolo}</ProvedorDoRedesign> : miolo);
};

afterEach(cleanup);

describe("Assinar pela Stripe no v2", () => {
  it("com a chave ligada: cabeçalho das configurações e um cartão de plano por plano", () => {
    const { container } = montar(true);
    expect(container.querySelector('header[data-rd-configuracoes="cabecalho"] h1')?.textContent).toBe("Assinar");
    expect(container.querySelectorAll('[data-slot="card"][data-rd-ajustes="cartao-do-plano"]')).toHaveLength(2);
  });

  it("com a chave desligada: nenhuma marca do redesign", () => {
    const { container } = montar(false);
    expect(container.querySelectorAll("[data-rd-configuracoes], [data-rd-ajustes]")).toHaveLength(0);
  });

  it("o plano do link de cadastro sai destacado; sem ele, nenhum", () => {
    const { container, rerender } = render(<AssinarPelaStripeClient {...dados} planoInicial="max" />);
    const marcados = container.querySelectorAll('[data-plano-escolhido="sim"]');
    expect(marcados).toHaveLength(1);
    expect(marcados[0]!.textContent).toContain("Max");
    rerender(<AssinarPelaStripeClient {...dados} />);
    expect(container.querySelectorAll('[data-plano-escolhido="sim"]')).toHaveLength(0);
  });
});
