/**
 * Páginas públicas do cliente final (/legal/*) no redesign, onda 7.
 *
 * (a) desligada: nenhum `data-rd-sistema`, sem avatar, sem índice, sem id de seção;
 * (b) ligada: avatar com as iniciais da marca, índice com uma âncora por seção
 *     existente (cada href aponta para um id que existe) e seções marcadas.
 * NÃO prova a aparência: jsdom não pinta.
 */
import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ ligado: false }));

vi.mock("@/lib/branding/saida", () => ({
  marcaDaSaida: async () => ({ nome: "Clínica Bem Estar", logoUrl: null, accent: "#123456" }),
}));
vi.mock("@/lib/redesign/chave", () => ({ redesignNaRequisicao: async () => h.ligado }));
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({ auth: { getUser: async () => ({ data: { user: null } }) } }),
}));
vi.mock("@/lib/i18n/idiomaAnonimo", () => ({ idiomaDoVisitante: async () => "pt-BR" }));
vi.mock("@/lib/legal/operador", () => ({
  resolverOperador: async () => ({
    sistema: "Marca da Revenda",
    nome: null,
    razaoSocial: null,
    cnpj: null,
    dpoEmail: null,
    politicaPropria: null,
    resolvido: false,
    pais: null,
  }),
  nomeDoOperador: () => "o operador desta instalação",
}));
vi.mock("next/link", () => ({
  default: ({ href, children, ...r }: { href: string; children: React.ReactNode }) => (
    <a href={href} {...r}>
      {children}
    </a>
  ),
}));

import LegalLayout from "@/app/legal/layout";
import DataDeletionPage from "@/app/legal/data-deletion/page";

afterEach(() => {
  cleanup();
  h.ligado = false;
});

async function pagina() {
  return render(await LegalLayout({ children: await DataDeletionPage() }));
}

describe("redesign onda 7: páginas públicas do cliente final", () => {
  it("desligada: DOM de antes, sem nenhuma peça do redesign", async () => {
    const { container } = await pagina();
    expect(container.querySelector("[data-rd-sistema]")).toBeNull();
    expect(container.querySelector("nav")).toBeNull();
    expect(container.querySelector("[id^='secao-']")).toBeNull();
    // A marca segue como texto simples.
    expect(container.querySelector("header p")?.textContent).toBe("Clínica Bem Estar");
  });

  it("ligada: avatar com as iniciais e nome da marca no cabeçalho", async () => {
    h.ligado = true;
    const { container } = await pagina();
    expect(container.querySelector("[data-rd-sistema='avatar']")?.textContent).toBe("CB");
    expect(container.querySelector("[data-rd-sistema='marca']")?.textContent).toBe("CBClínica Bem Estar");
  });

  it("ligada: um chip por seção, cada âncora aponta para uma seção existente", async () => {
    h.ligado = true;
    const { container } = await pagina();
    const chips = Array.from(container.querySelectorAll("[data-rd-sistema='indice'] a"));
    const secoes = container.querySelectorAll("section[data-rd-sistema='secao']");
    expect(chips).toHaveLength(6);
    expect(secoes).toHaveLength(6);
    for (const chip of chips) {
      const id = (chip.getAttribute("href") ?? "").slice(1);
      expect(container.querySelector(`section#${id}`)).not.toBeNull();
    }
    // Rótulo = título da seção sem o número.
    expect(chips[1]?.textContent).toBe("Como pedir");
  });

  it("ligada: sem data inventada (não existe 'Atualizado em' nesta página)", async () => {
    h.ligado = true;
    const { container } = await pagina();
    expect(container.textContent).not.toMatch(/Atualizado em/i);
  });
});
