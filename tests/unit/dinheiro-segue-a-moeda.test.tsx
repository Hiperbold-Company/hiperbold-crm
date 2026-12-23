/**
 * Quem escolhe o formato do dinheiro é a MOEDA, nunca o idioma da tela: real em
 * tela em inglês continua "R$ 1.729,00", e dólar em tela em português continua
 * "$1,729.00".
 */
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { PainelDaAssinatura } from "@/components/cobranca/PainelDaAssinatura";
import { FichasDoModulo } from "@/components/modulos/FichasDoModulo";
import { precoNoSeletor } from "@/lib/billing/planos/preco-no-seletor";
import type { DadosDoPainel } from "@/lib/cobranca/painel";
import { lerPendencias } from "@/lib/conversoes/estado-da-conexao";
import { IdiomaProvider } from "@/lib/i18n/IdiomaProvider";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

/** O `Intl` separa "R$" do número com espaço não separável. */
const plano = (s: string | null | undefined) => (s ?? "").replace(/[\u00a0\u202f]/g, " ");

describe("dinheiro segue a moeda", () => {
  it("painel da assinatura em inglês: plano em real", () => {
    const dados: DadosDoPainel = {
      assinatura: {
        estado: "ativa", trial_ate: null, prazo_extra_ate: null, proximo_vencimento: null, vencida_desde: null,
        cancela_no_fim: false, modo: null, provedor: null, link_de_pagamento: null, assinaturas_vivas: 0, plano_agendado: null,
        periodo_pago_desde: null, troca_pagamento_url: null, troca_status: null, pagamento_inicial_pendente: false,
      },
      plano: { id: "p", nome: "Pro", preco_cents: 172900, intervalo: "mes", max_assentos: 1, max_canais: 1 },
      uso: { assentos: 1, canais: 1 },
      planosParaTroca: [],
      fuso: null,
      checkout: { provedor: null, documentoDoCadastro: null },
    };
    const { container } = render(<PainelDaAssinatura dados={dados} idioma="en" />);
    expect(plano(container.textContent)).toContain("R$ 1.729,00");
  });

  it("ficha de módulo: real em tela em inglês e dólar em tela em português", async () => {
    vi.stubGlobal("fetch", () =>
      Promise.resolve({
        ok: true,
        status: 200,
        json: () =>
          Promise.resolve({
            data: {
              rotulo: { "pt-BR": "Orçamento" },
              campos: [{ slug: "valor", tipo: "dinheiro" }],
              fichas: [
                { id: "a", valor_cents: 172900, valor_moeda: "BRL" },
                { id: "b", valor_cents: 172900, valor_moeda: "USD" },
              ],
            },
          }),
      } as Response),
    );
    for (const idioma of ["en", "pt-BR"] as const) {
      const { container } = render(
        <IdiomaProvider locale={idioma}>
          <FichasDoModulo modulo="m" objeto="o" contatoId="c" />
        </IdiomaProvider>,
      );
      await screen.findByText("$1,729.00");
      expect(plano(container.textContent)).toContain("R$ 1.729,00");
      cleanup();
    }
  });

  it("seletor de plano do admin: cada moeda na sua convenção", () => {
    const pro = { price_monthly_cents: 172900, price_monthly_usd_cents: 172900 };
    expect(precoNoSeletor(pro, "stripe")).toEqual({ tipo: "preco", texto: "$1,729.00" });
    const real = precoNoSeletor(pro, "asaas");
    expect(plano(real.tipo === "preco" ? real.texto : "")).toBe("R$ 1.729,00");
  });

  it("pendências de conversão: a moeda do envio, senão a do negócio, senão real", async () => {
    const base = { lead_id: "l", event_name: "Purchase", platform: "meta_ads", status: "error", value_cents: 1 };
    const data = [
      { ...base, crm_leads: { title: "a", currency: "USD" } },
      { ...base, crm_leads: [{ title: "b", currency: null }] },
      // o negócio trocou de moeda depois do envio: o valor gravado continua na do envio
      { ...base, currency: "BRL", crm_leads: { title: "c", currency: "USD" } },
    ];
    let colunas = "";
    const q: Record<string, unknown> = { then: (ok: (v: unknown) => unknown) => ok({ data }) };
    for (const m of ["eq", "neq", "or", "order", "limit"]) q[m] = () => q;
    q.select = (c: string) => ((colunas = c), q);
    const pendencias = await lerPendencias({ from: () => q } as never, "org");
    expect(colunas).toContain("crm_leads(title, currency)");
    expect(pendencias.map((p) => p.moeda)).toEqual(["USD", "BRL", "BRL"]);
  });
});
