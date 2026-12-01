/**
 * Recursos opcionais: "Onde aparece no menu" sai do NAV_CATALOG, nunca de texto escrito à mão.
 */
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { CartaoDoRecurso } from "@/components/recursos-opcionais/CartaoDoRecurso";
import { RECURSOS_OPCIONAIS, type RecursoOpcional } from "@/lib/recursos-opcionais/catalogo";
import { caminhoNoMenu } from "@/lib/recursos-opcionais/caminho-no-menu";
import { NAV_CATALOG } from "@/lib/navigation/catalogo";

const recurso = (id: string): RecursoOpcional => {
  const r = RECURSOS_OPCIONAIS.find((x) => x.id === id);
  if (!r) throw new Error(`recurso ${id} não existe`);
  return r;
};

const cartao = (r: RecursoOpcional) =>
  renderToStaticMarkup(
    <CartaoDoRecurso recurso={r} estado="ligado" rotuloDoEstado="Ligado" ajustar={null} idioma="pt-BR" />,
  );

describe("caminhoNoMenu", () => {
  it("crm_b2b devolve Empresas, Pessoas e Importações, no grupo e no hub certos", () => {
    const textos = caminhoNoMenu(recurso("modulo:crm_b2b")).map((c) => c.texto);
    expect(textos).toContain("CRM › Ver tudo em CRM › Empresas");
    expect(textos).toContain("CRM › Ver tudo em CRM › Pessoas");
    expect(textos.some((t) => t.startsWith("CRM › ") && t.endsWith("› Importações"))).toBe(true);
  });

  it("recurso sem porta devolve vazio e o cartão diz que não aparece no menu", () => {
    const semPorta = RECURSOS_OPCIONAIS.find((r) => !r.modulo && !r.capacidade);
    expect(semPorta).toBeDefined();
    expect(caminhoNoMenu(semPorta!)).toEqual([]);
    const html = cartao(semPorta!);
    expect(html).toContain("Não aparece no menu");
    expect(html).not.toContain("Onde aparece no menu");
  });

  it("o cartão de crm_b2b mostra o caminho", () => {
    const html = cartao(recurso("modulo:crm_b2b"));
    expect(html).toContain("Onde aparece no menu");
    expect(html).toContain("Ver tudo em CRM");
  });

  it("percorre todos os recursos sem lançar erro", () => {
    for (const r of RECURSOS_OPCIONAIS) {
      expect(() => caminhoNoMenu(r)).not.toThrow();
      expect(() => cartao(r)).not.toThrow();
    }
  });

  it("o texto vem do catálogo: mudar o rótulo real de Empresas muda o resultado", () => {
    const porta = (NAV_CATALOG as readonly { href: string; label: string }[]).find(
      (d) => d.href === "/app/companies",
    ) as { label: string };
    const original = porta.label;
    try {
      porta.label = "Contas B2B (teste)";
      const textos = caminhoNoMenu(recurso("modulo:crm_b2b")).map((c) => c.texto);
      expect(textos).toContain("CRM › Ver tudo em CRM › Contas B2B (teste)");
      expect(textos).not.toContain("CRM › Ver tudo em CRM › Empresas");
    } finally {
      porta.label = original;
    }
  });
});
