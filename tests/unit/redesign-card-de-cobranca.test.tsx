/**
 * O card Cobrança do tenant no redesign (v2): marcas `data-rd-plataforma` só
 * com a chave ligada, o DOM igual com ela desligada, e o CSS no bloco da
 * plataforma, todo sob `[data-redesign="ligado"]`.
 */
import fs from "node:fs";
import path from "node:path";
import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
vi.mock("@tanstack/react-query", () => ({ useQueryClient: () => ({ invalidateQueries: vi.fn() }) }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock("@/lib/api/client", () => ({ apiClient: { post: vi.fn(), patch: vi.fn(), delete: vi.fn() } }));
vi.mock("@/components/feedback/ApiErrorToast", () => ({ showApiError: vi.fn() }));

import { CardDeCobranca, type AssinaturaDoCard } from "@/components/admin/tenants/CardDeCobranca";
import { ProvedorDoRedesign } from "@/lib/redesign/contexto";

const BASICO = { id: "cccccccc-0000-4000-8000-000000000001", nome: "Básico", arquivado_em: null };
const PAGO: AssinaturaDoCard = {
  plano_id: BASICO.id,
  estado: "ativa",
  trial_ate: null,
  prazo_extra_ate: null,
  provedor: null,
  plano_agendado_id: null,
  proximo_vencimento: "2027-01-04T00:00:00Z",
  pagamento_manual_em: "2026-12-04",
};

const montar = (ligado: boolean, assinatura = PAGO, suspensa = false) =>
  render(
    <ProvedorDoRedesign ligado={ligado}>
      <CardDeCobranca orgId="o1" planos={[BASICO]} assinatura={assinatura} suspensaPorCobranca={suspensa} rotuloAntigo={null} />
    </ProvedorDoRedesign>,
  ).container;

afterEach(cleanup);

describe("card Cobrança no redesign", () => {
  it("ligado: card, resumo, Pago até, seções, quadro e campos do pagamento marcados", () => {
    const c = montar(true, PAGO, true);
    const pecas = [...c.querySelectorAll("[data-rd-plataforma]")].map((e) => e.getAttribute("data-rd-plataforma"));
    for (const p of ["cobranca", "cobranca-aviso", "cobranca-resumo", "cobranca-pago-ate", "cobranca-secao", "cobranca-pagamento", "cobranca-campos"]) {
      expect(pecas).toContain(p);
    }
    expect(c.querySelector('[data-rd-plataforma="cobranca-pago-ate"]')?.tagName).toBe("DD");
    expect(c.querySelector('[data-rd-plataforma="cobranca-campos"] button')?.textContent).toBe("Registrar pagamento");
  });

  it("desligado: nenhuma marca, e o DOM é o mesmo sem os atributos", () => {
    const desligado = montar(false, PAGO, true).innerHTML;
    cleanup();
    const ligado = montar(true, PAGO, true).innerHTML;
    expect(desligado).not.toContain("data-rd-plataforma");
    expect(ligado.replace(/ data-rd-plataforma="[^"]*"/g, "")).toBe(desligado);
  });

  it("com provedor: sem quadro de pagamento manual, sem Pago até", () => {
    const c = montar(true, { ...PAGO, provedor: "asaas" });
    expect(c.querySelector('[data-rd-plataforma="cobranca-pagamento"]')).toBeNull();
    expect(c.querySelector('[data-rd-plataforma="cobranca-pago-ate"]')).toBeNull();
  });

  it("CSS: dentro do bloco da plataforma e todo sob a chave ligada", () => {
    const css = fs.readFileSync(path.join(process.cwd(), "app/globals.css"), "utf8");
    const ini = css.indexOf("/* ── Cobrança do tenant (v2)");
    const fim = css.indexOf("/* redesign: onda5 plataforma — fim");
    expect(ini).toBeGreaterThan(css.indexOf("/* redesign: onda5 plataforma ─"));
    expect(fim).toBeGreaterThan(ini);
    const bloco = css.slice(ini, fim);
    const seletores = bloco.match(/^[^@/\s}][^{]*\{/gm) ?? [];
    expect(seletores.length).toBeGreaterThan(10);
    for (const s of seletores) for (const parte of s.replace("{", "").split(",")) expect(parte.trim()).toMatch(/^\[data-redesign="ligado"\]/);
    expect(bloco).not.toContain("!important");
  });
});
